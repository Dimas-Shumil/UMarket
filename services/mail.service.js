import {requestMailCurrent} from './request-notification.service.js';
import nodemailer from 'nodemailer';
import { logisticsMailEvents,logisticsMailCurrent } from './order-notification.service.js';

import { mailSettings, smtpSettings } from '../config/mail.js';
export { smtpSettings };

export async function deliverOne(db, security, send, env, from) {
  const [job] = await db.$queryRaw`UPDATE "OutboxMessage" SET status='PROCESSING', attempts=attempts+1,
    "lockedUntil"=now()+interval '2 minutes' WHERE id=(SELECT id FROM "OutboxMessage"
    WHERE (kind IN ('AUTH_EMAIL','ORDER_ACCOUNT_CLAIM') OR (${process.env.FITTING_EMAIL_ENABLED==='1'}::boolean AND kind='FITTING_EVENT') OR (${process.env.CONSULTATION_EMAIL_ENABLED==='1'}::boolean AND kind='CONSULTATION_EVENT') OR (${process.env.ORDER_EMAIL_ENABLED==='1'}::boolean AND kind IN ('ORDER_CREATED','ORDER_CONFIRMED','ORDER_READY_FOR_PICKUP','ORDER_CANCELLED','ORDER_LOGISTICS_PLANNED','ORDER_TRANSFER_STARTED','ORDER_ASSEMBLED','ORDER_ASSEMBLED_STAFF','ORDER_DELIVERY_QUOTE','ORDER_DELIVERY_DECIDED','ORDER_LOGISTICS_ISSUE','ORDER_CANCELLATION_REQUESTED'))) AND ((status='PENDING' AND "nextAttemptAt"<=now()) OR
    (status='PROCESSING' AND "lockedUntil"<now())) ORDER BY "nextAttemptAt" LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING *`;
  if (!job) return;
  const where = { id: job.id, status: 'PROCESSING', attempts: job.attempts };
  const challenge = job.kind==='AUTH_EMAIL'?await db.authChallenge.findUnique({ where: { id: job.operationId } }):null;
  if (job.kind==='AUTH_EMAIL'&&(!challenge || challenge.consumedAt || +challenge.expiresAt <= Date.now() || challenge.attempts >= 5)) {
    await db.outboxMessage.updateMany({ where, data: { status: 'FAILED', lockedUntil: null, payload: {}, lastErrorCode: 'OBSOLETE' } });
    return;
  }
  try {
    const { address, secret, subject, text, logisticsContext, requestContext } = security.open(job.payload);
    if(job.kind==='ORDER_ACCOUNT_CLAIM'){
      const claim=await db.orderClaimChallenge.findUnique({where:{id:job.operationId},include:{customer:{include:{user:true}},order:{include:{accountLink:true}}}});
      if(!claim||claim.consumedAt||+claim.expiresAt<=Date.now()||claim.attempts>=5||claim.order.accountLink||claim.customer.user.email!==address){await db.outboxMessage.updateMany({where,data:{status:'FAILED',lockedUntil:null,payload:{},lastErrorCode:'OBSOLETE'}});return;}
      await send({from,to:address,subject:'Подтверждение привязки заказа',text:'Заказ '+claim.order.number+'. Код подтверждения (15 минут): '+secret});
    }else if(['FITTING_EVENT','CONSULTATION_EVENT'].includes(job.kind)){
      if(!await requestMailCurrent(db,job,address,requestContext)){await db.outboxMessage.updateMany({where,data:{status:'FAILED',lockedUntil:null,payload:{},lastErrorCode:'OBSOLETE'}});return;}
      await send({from,to:address,subject,text});
    }else if(job.kind!=='AUTH_EMAIL'){
      const order=await db.order.findUnique({where:{id:job.operationId}});
      const event=logisticsMailEvents[job.kind];
      const staff=job.kind==='ORDER_CREATED'||event?.staff;
      if(!order|| (staff?process.env.TO_EMAIL?.trim()!==address:order.email!==address)|| (event&&!await logisticsMailCurrent(db,order,job.kind,logisticsContext))||(job.kind==='ORDER_CANCELLED'&&order.status!=='CANCELLED')|| (job.kind==='ORDER_READY_FOR_PICKUP'&&order.status!=='READY_FOR_PICKUP')||(job.kind==='ORDER_CONFIRMED'&&['CANCELLED','COMPLETED'].includes(order.status))){await db.outboxMessage.updateMany({where,data:{status:'FAILED',lockedUntil:null,payload:{},lastErrorCode:'OBSOLETE'}});return;}
      await send({from,to:address,subject,text});
    }else{
    const verify = challenge.purpose === 'VERIFY_EMAIL';
    const invite = challenge.purpose === 'STAFF_INVITATION';
    const staffReset = challenge.purpose === 'STAFF_RESET_PASSWORD';
    const link = new URL(invite ? '/admin/accept-invitation' : staffReset ? '/admin/reset-password' : '/reset-password', env.APP_URL);
    if (!verify) link.hash = new URLSearchParams({ id: challenge.id, token: secret }).toString();
    await send({ from, to: address, subject: verify ? 'Подтверждение электронной почты' : invite ? 'Приглашение в рабочий кабинет' : staffReset ? 'Восстановление рабочего доступа' : 'Восстановление пароля',
      text: verify ? 'Код подтверждения: ' + secret : (invite ? 'Для установки рабочего пароля (24 часа) откройте ссылку: ' : 'Для смены пароля (30 минут) откройте ссылку: ') + link.href });
    }
  } catch {
    const terminal = job.attempts >= 5;
    await db.outboxMessage.updateMany({ where, data: { status: terminal ? 'FAILED' : 'PENDING', lockedUntil: null,
      ...(terminal ? { payload: {} } : {}), nextAttemptAt: new Date(Date.now() + 5000 * 2 ** job.attempts), lastErrorCode: 'MAIL_DELIVERY' } });
    return;
  }
  await db.outboxMessage.updateMany({ where, data: { status: 'SENT', sentAt: new Date(), lockedUntil: null, payload: {}, lastErrorCode: null } });
}
export function startMailer(db, security, env, logger) {
  const { transportOptions, from } = mailSettings(env);
  const transport = nodemailer.createTransport(transportOptions);
  let running;
  const tick = () => {
    if (!running) running = deliverOne(db, security, message => transport.sendMail(message), env, from)
      .catch(() => logger.error('Auth mail queue unavailable')).finally(() => { running = undefined; });
  };
  const timer = setInterval(tick, 1000);
  timer.unref();
  return async () => { clearInterval(timer); await running; transport.close(); };
}

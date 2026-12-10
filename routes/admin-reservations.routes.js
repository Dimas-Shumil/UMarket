import { z } from 'zod';
import { createReservation, cancelReservation } from '../services/reservation.service.js';
import { reject } from '../services/auth.service.js';

const uuid = z.uuid().transform(value => value.toLowerCase());
const createInput = z.strictObject({ itemId: uuid, operationId: uuid, purpose: z.enum(['PURCHASE', 'FITTING', 'PICKUP']) });
const cancelInput = z.strictObject({ operationId: uuid });
function parse(schema, input) {
  const parsed = schema.safeParse(input);
  if (!parsed.success) reject(400);
  return parsed.data;
}
async function respond(res, work) {
  try {
    const outcome = await work();
    if (outcome.status === 409) return res.status(409).json({ error: { code: 'RESERVATION_CONFLICT', message: outcome.message } });
    return res.status(outcome.status).json(outcome.result);
  } catch (error) {
    if (!['P2002', 'P2034'].includes(error.code)) throw error;
    return res.status(409).json({ error: { code: 'RESERVATION_CONFLICT', message: 'Конфликт данных. Повторите операцию с тем же идентификатором.' } });
  }
}
export function attachReservations(api, db, guard) {
  api.post('/reservations', guard.requireEmployee, guard.requireCsrf, async (req, res) => {
    const input = parse(createInput, req.body);
    await respond(res, () => createReservation(db, req.adminSession, input, req.id));
  });
  api.post('/reservations/:reservationId/cancel', guard.requireEmployee, guard.requireCsrf, async (req, res) => {
    const input = { ...parse(cancelInput, req.body), reservationId: parse(uuid, req.params.reservationId) };
    await respond(res, () => cancelReservation(db, req.adminSession, input, req.id));
  });
}

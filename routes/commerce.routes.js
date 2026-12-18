import { commercePolicy } from '../config/commerce.js';
export function attachCommerce(api,env) {
  api.get('/commerce',(_req,res)=>{
    const cfg=commercePolicy(env);
    // Fake is an internal QA mechanism, not a public payment option.
    res.set('Cache-Control','no-store').json({orders:cfg.ORDERS_ENABLED,fittings:cfg.FITTINGS_ENABLED,consultations:cfg.CONSULTATIONS_ENABLED,onlinePayment:false});
  });
}

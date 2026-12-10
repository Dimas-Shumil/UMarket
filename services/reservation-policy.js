// Preliminary business rules from «Доставка и покупка», section 6.
// Defaults used for documentation/tests; live creation reads versioned PostgreSQL settings.
export const reservationDurationMs = Object.freeze({ PURCHASE: 2 * 3600000, FITTING: 24 * 3600000, PICKUP: 48 * 3600000 });
export const safeReleasePaymentStates = Object.freeze(['NOT_STARTED', 'CONFIRMED_UNPAID']);
export const canReleaseReservation = state => safeReleasePaymentStates.includes(state);
export const activeReservation = { status: 'ACTIVE' };
export const noActiveReservation = { reservations: { none: activeReservation } };

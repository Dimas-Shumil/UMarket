import { safeErrorType } from '../lib/logger.js';

const errors = {
  400: ['BAD_REQUEST', 'Некорректный запрос.'],
  401: ['UNAUTHORIZED', 'Требуется авторизация.'],
  403: ['FORBIDDEN', 'Запрос заблокирован.'],
  404: ['NOT_FOUND', 'Маршрут не найден.'],
  405: ['METHOD_NOT_ALLOWED', 'Метод не поддерживается.'],
  409: ['CONFLICT', 'Операция конфликтует с текущим состоянием данных.'],
  429: ['TOO_MANY_REQUESTS', 'Слишком много попыток.'],
  413: ['PAYLOAD_TOO_LARGE', 'Размер запроса превышает допустимый лимит.'],
  415: ['UNSUPPORTED_MEDIA_TYPE', 'Неподдерживаемый формат запроса.'],
  500: ['INTERNAL_SERVER_ERROR', 'Произошла внутренняя ошибка сервера.'],
};
export function notFoundHandler(_req, _res, next) { next(Object.assign(new Error('Not found'), { status: 404 })); }
export function createErrorHandler(logger) {
  return (error, req, res, next) => {
    if (res.headersSent) { logger.error({ requestId: req.id }, 'Response already started'); return next(new Error('Response failed')); }
    let status = error?.statusCode ?? error?.status ?? 500;
    if (!Number.isInteger(status) || status < 400 || status > 599) status = 500;
    const [code, message] = error?.type === 'entity.parse.failed'
      ? ['INVALID_JSON', 'Некорректный JSON в теле запроса.']
      : errors[status] ?? (status < 500 ? ['REQUEST_REJECTED', 'Запрос отклонён.'] : errors[500]);
    if (status >= 500) logger.error({ requestId: req.id, status, errorType: safeErrorType(error) }, 'Request failed');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(status).json({ ok: false, error: { code, message }, requestId: req.id });
  };
}

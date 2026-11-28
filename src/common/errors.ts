export type ErrorCode = 'VALIDATION_ERROR'|'UNAUTHORIZED'|'NOT_FOUND'|'CONFLICT'|'INVALID_SIGNATURE'|'RATE_LIMITED';
export const errorBody = (code:ErrorCode,message:string) => ({error:{code,message}});

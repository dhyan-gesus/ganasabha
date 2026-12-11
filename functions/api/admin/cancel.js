import { handle } from '../../../lib/bookings.js';
export const onRequest = (context) => handle(context, 'admin/cancel');

import {z} from 'zod';

const _schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().optional(),
  DB_POOL_MAX: z.coerce.number().int().positive().default(10),
  TRIAL_DAYS: z.coerce.number().positive().default(14),
  DEFAULT_SEARCH_RADIUS_KM: z.coerce.number().default(2),
  INVENTORY_FRESH_MINUTES: z.coerce.number().default(60),
  RESERVATION_TTL_MINUTES: z.coerce.number().default(15),
  ADMIN_API_KEY: z.string().optional(),
  // true only behind a reverse proxy/load balancer that sets X-Forwarded-For; otherwise clients could spoof their IP.
  TRUST_PROXY: z.enum(['true', 'false']).default('false').transform(v => v === 'true'),
  WHATSAPP_PROVIDER: z.enum(['mock','cloud','dial']).default('mock'),
  WHATSAPP_ACCESS_TOKEN: z.string().optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
  WHATSAPP_VERIFY_TOKEN: z.string().optional(),
  WHATSAPP_APP_SECRET: z.string().optional(),
  DIAL_API_KEY: z.string().optional(),
  DIAL_WEBHOOK_SECRET: z.string().optional(),
  DIAL_PHONE_NUMBER: z.string().optional(),
  DIAL_BASE_URL: z.string().default('https://api.getdial.ai'),
  // Voice notes and native-script text (Indian languages). Unset: voice notes get a "please type" reply.
  SARVAM_API_KEY: z.string().optional(),
  // Public https origin of this API, used for one-time prescription links. Unset: prescription forwarding is off.
  PUBLIC_BASE_URL: z.string().url().transform(v => v.replace(/\/+$/, '')).optional(),
});

const _parsed = _schema.safeParse(process.env);
if (!_parsed.success) {
  console.error('Bad environment config:', _parsed.error.flatten().fieldErrors);
  process.exit(1);
}
export const env = _parsed.data;
if (env.NODE_ENV === 'production') {
  const missing: string[] = [];
  if (!env.ADMIN_API_KEY || env.ADMIN_API_KEY === 'change-me') missing.push('ADMIN_API_KEY');
  if (env.WHATSAPP_PROVIDER === 'cloud') {
    for (const [name, value] of [['WHATSAPP_ACCESS_TOKEN', env.WHATSAPP_ACCESS_TOKEN], ['WHATSAPP_PHONE_NUMBER_ID', env.WHATSAPP_PHONE_NUMBER_ID], ['WHATSAPP_VERIFY_TOKEN', env.WHATSAPP_VERIFY_TOKEN], ['WHATSAPP_APP_SECRET', env.WHATSAPP_APP_SECRET]] as const) if (!value) missing.push(name);
  }
  if (env.WHATSAPP_PROVIDER === 'dial') {
    if (!env.DIAL_API_KEY) missing.push('DIAL_API_KEY');
    if (!env.DIAL_WEBHOOK_SECRET) missing.push('DIAL_WEBHOOK_SECRET');
  }
  if (env.PUBLIC_BASE_URL && !env.PUBLIC_BASE_URL.startsWith('https://')) missing.push('PUBLIC_BASE_URL (must be https)');
  if (missing.length) throw new Error(`Missing production configuration: ${missing.join(', ')}`);
}
export const settings = {
  port: env.PORT,
  searchRadiusKm: env.DEFAULT_SEARCH_RADIUS_KM,
  inventoryFreshMs: env.INVENTORY_FRESH_MINUTES * 60_000,
  reservationTtlMs: env.RESERVATION_TTL_MINUTES * 60_000,
};

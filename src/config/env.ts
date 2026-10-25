import {z} from 'zod';

const _schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().default(3000),
  DEFAULT_SEARCH_RADIUS_KM: z.coerce.number().default(2),
  INVENTORY_FRESH_MINUTES: z.coerce.number().default(60),
  RESERVATION_TTL_MINUTES: z.coerce.number().default(15),
  ADMIN_API_KEY: z.string().optional(),
  WHATSAPP_PROVIDER: z.enum(['mock','cloud','dial']).default('mock'),
  WHATSAPP_ACCESS_TOKEN: z.string().optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
  WHATSAPP_VERIFY_TOKEN: z.string().optional(),
  WHATSAPP_APP_SECRET: z.string().optional(),
  DIAL_API_KEY: z.string().optional(),
  DIAL_WEBHOOK_SECRET: z.string().optional(),
  DIAL_PHONE_NUMBER: z.string().optional(),
  DIAL_BASE_URL: z.string().default('https://api.getdial.ai'),
});

const _parsed = _schema.safeParse(process.env);
if (!_parsed.success) {
  console.error('Bad environment config:', _parsed.error.flatten().fieldErrors);
  process.exit(1);
}
export const env = _parsed.data;
export const settings = {
  port: env.PORT,
  searchRadiusKm: env.DEFAULT_SEARCH_RADIUS_KM,
  inventoryFreshMs: env.INVENTORY_FRESH_MINUTES * 60_000,
  reservationTtlMs: env.RESERVATION_TTL_MINUTES * 60_000,
};

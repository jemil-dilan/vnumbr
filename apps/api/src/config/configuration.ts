import './env.js';
import { validateEnvironment } from './env.validation.js';

const env = validateEnvironment(process.env);

export type AppConfig = {
  nodeEnv: 'development' | 'test' | 'production';
  isProduction: boolean;
  port: number;
  webOrigin: string;
  apiPublicUrl: string;
  integrationMode: 'mock' | 'sandbox' | 'live';
  pvacodesMode: 'real' | 'mock';
  salesEnabled: boolean;
  supportedCurrencies: string[];
  redisConfigured: boolean;
  orderVelocityLimit: number;
  orderVelocityWindowMinutes: number;
  dailyInstantCap: number;
  activeRentalCap: number;
  manualReviewVolume: number;
};

export const config: AppConfig = Object.freeze({
  nodeEnv: env.NODE_ENV,
  isProduction: env.NODE_ENV === 'production',
  port: env.PORT,
  webOrigin: env.WEB_ORIGIN,
  apiPublicUrl: (env.API_PUBLIC_URL ?? 'http://localhost:3000').replace(/\/+$/, ''),
  integrationMode: env.INTEGRATION_MODE,
  pvacodesMode: env.INTEGRATION_MODE === 'mock' ? 'mock' : env.PVACODES_MODE,
  salesEnabled: env.SALES_ENABLED,
  supportedCurrencies: env.SUPPORTED_CURRENCIES,
  redisConfigured: Boolean(env.REDIS_URL),
  orderVelocityLimit: env.ORDER_VELOCITY_LIMIT,
  orderVelocityWindowMinutes: env.ORDER_VELOCITY_WINDOW_MINUTES,
  dailyInstantCap: env.DAILY_INSTANT_CAP,
  activeRentalCap: env.ACTIVE_RENTAL_CAP,
  manualReviewVolume: env.MANUAL_REVIEW_VOLUME,
});

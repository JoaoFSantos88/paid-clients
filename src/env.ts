export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  OWNER_EMAIL: string;
  MAIL_FROM: string;
  REMINDER_DAYS: string;
  DEFAULT_CURRENCY: string;
  TIMEZONE: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  RESEND_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  EMAIL_DRY_RUN?: string;
  DEV_AUTH_BYPASS?: string;
}

export function reminderDays(env: Env): number {
  const n = Number.parseInt(env.REMINDER_DAYS, 10);
  return Number.isFinite(n) && n >= 0 ? n : 30;
}

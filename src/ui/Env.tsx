import type { Environment } from "../data/api";

export const ENV_LABEL: Record<Environment, string> = { production: "Production", staging: "Staging", local: "Local" };
export const ENV_SHORT: Record<Environment, string> = { production: "prod", staging: "stg", local: "local" };

/** The connection's environment, quietly. Production is the only one with a tone. */
export function EnvBadge({ env, short = false }: { env: Environment | null | undefined; short?: boolean }) {
  if (!env) return null;
  return <span className={`env env-${env}`}>{short ? ENV_SHORT[env] : ENV_LABEL[env]}</span>;
}

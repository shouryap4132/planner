import { createContext, useContext, useMemo, type ReactNode } from "react";
import { createApi, type Api, type Transport } from "@pc/client";

const ApiCtx = createContext<Api | null>(null);

export function ApiProvider({ transport, children }: { transport: Transport; children: ReactNode }) {
  const api = useMemo(() => createApi(transport), [transport]);
  return <ApiCtx.Provider value={api}>{children}</ApiCtx.Provider>;
}

export function useApi(): Api {
  const api = useContext(ApiCtx);
  if (!api) throw new Error("ApiProvider missing");
  return api;
}

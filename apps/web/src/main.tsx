import "@pc/ui/theme-boot";
import "@pc/ui/styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App, getOrCreateClientId } from "@pc/app";
import { createWebPlatform } from "./platform.ts";

const platform = createWebPlatform(getOrCreateClientId("web"));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App platform={platform} />
  </StrictMode>,
);

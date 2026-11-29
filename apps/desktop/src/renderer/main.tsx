import "@pc/ui/theme-boot";
import "@pc/ui/styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@pc/app";
import { createDesktopPlatform } from "./platform.ts";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App platform={createDesktopPlatform()} />
  </StrictMode>,
);

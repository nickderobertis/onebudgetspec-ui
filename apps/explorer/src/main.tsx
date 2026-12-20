import "@onebudgetspec/ui/styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app";

const host = document.getElementById("root");
if (!host) throw new Error("index.html has no #root element to mount the explorer in");
createRoot(host).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

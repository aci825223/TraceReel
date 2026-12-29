import React from "react";
import ReactDOM from "react-dom/client";
import "@/styles/app.css";
import { I18nProvider } from "@/lib/i18n";
import { App } from "./App";

// Default to dark studio mode unless the user explicitly persisted a theme via BoardUI ThemeToggle.
if (typeof window !== "undefined") {
  const saved = window.localStorage.getItem("boardui:theme");
  if (saved === "light") {
    document.documentElement.classList.remove("dark");
  } else {
    document.documentElement.classList.add("dark");
    if (!saved) {
      window.localStorage.setItem("boardui:theme", "dark");
    }
  }
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </React.StrictMode>
);

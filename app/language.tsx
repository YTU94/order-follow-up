"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { english } from "../lib/english";

export type Language = "zh-CN" | "en";
const storageKey = "position-watch.language";
const LanguageContext = createContext<{ language: Language; select: (value: Language) => void } | null>(null);

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const [language, setLanguage] = useState<Language>("zh-CN");
  useEffect(() => {
    function restore() {
      try { setLanguage(localStorage.getItem(storageKey) === "en" ? "en" : "zh-CN"); } catch { /* Storage may be disabled. */ }
    }
    restore();
    function onStorage(event: StorageEvent) {
      if (event.key === storageKey || event.key === null) restore();
    }
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
  function select(value: Language) {
    setLanguage(value);
    try { localStorage.setItem(storageKey, value); } catch { /* The choice still applies to this visit. */ }
  }
  return <LanguageContext.Provider value={{ language, select }}>{children}</LanguageContext.Provider>;
}

export function useLanguage() {
  const context = useContext(LanguageContext);
  if (!context) throw new Error("LanguageProvider is required");
  const { language, select } = context;
  const t = (value: string) => language === "en" && Object.hasOwn(english, value) ? english[value] : value;
  return { language, select, t };
}

export function LanguageSwitch() {
  const { language, select, t } = useLanguage();
  const alternate = language === "en" ? "zh-CN" : "en";
  return <div className="segments language-switch" role="group" aria-label={t("语言")}>
    <button type="button" className="language-alternate" lang={alternate} aria-label={alternate === "en" ? "English" : "中文"}
      onClick={() => select(alternate)}>{alternate === "en" ? "EN" : "中文"}</button>
    <button type="button" lang="zh-CN" aria-pressed={language === "zh-CN"} onClick={() => select("zh-CN")}>中文</button>
    <button type="button" lang="en" aria-pressed={language === "en"} onClick={() => select("en")}>English</button>
  </div>;
}

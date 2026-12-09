import { useEffect, useState } from "react";
import type { Language } from "./language";
import { OriginLink } from "./feed-ui";

type Translator = { translate: (text: string) => Promise<string>; destroy: () => void };
type Pair = { sourceLanguage: string; targetLanguage: string };
type TranslatorAPI = {
  availability: (pair: Pair) => Promise<string>;
  create: (pair: Pair) => Promise<Translator>;
};

function translationAPI() {
  return (window as Window & { Translator?: TranslatorAPI }).Translator;
}

export function usePostTranslator(language: Language) {
  const [attempt, setAttempt] = useState(0);
  const [session, setSession] = useState<{ language: Language; translator: Translator | null; downloadable: boolean } | null>(null);
  useEffect(() => {
    let active = true;
    let translator: Translator | undefined;
    const api = translationAPI();
    const pair = language === "en" ? { sourceLanguage: "zh", targetLanguage: "en" } : { sourceLanguage: "en", targetLanguage: "zh" };
    async function open() {
      if (!api) return;
      const status = await api.availability(pair);
      if (!active || status === "unavailable") return;
      if (status === "downloadable" && !navigator.userActivation.isActive) {
        setSession({ language, translator: null, downloadable: true });
        return;
      }
      translator = await api.create(pair);
      if (active) setSession({ language, translator, downloadable: false });
      else translator.destroy();
    }
    setSession(null);
    void open().catch(() => {});
    return () => { active = false; translator?.destroy(); };
  }, [language, attempt]);
  return { translator: session?.language === language ? session.translator : null,
    downloadable: session?.language === language && session.downloadable, enable: () => setAttempt(value => value + 1) };
}

export function PostText({ text, language, translator }: { text: string; language: Language; translator: Translator | null }) {
  const [result, setResult] = useState<{ text: string; language: Language; value: string } | null>(null);
  const [showOriginal, setShowOriginal] = useState(false);
  const source = /\p{Script=Han}/u.test(text) ? "zh-CN" : /[a-z]{2,}/i.test(text) ? "en" : null;
  const needsTranslation = source !== null && source !== language;
  useEffect(() => {
    let active = true;
    setShowOriginal(false);
    if (needsTranslation && translator) {
      void translator.translate(text).then(value => {
        if (active && value.trim()) setResult({ text, language, value });
      }).catch(() => {});
    }
    return () => { active = false; };
  }, [text, language, translator, needsTranslation]);
  if (!needsTranslation) return <>{text}</>;
  const translated = result?.text === text && result.language === language ? result.value : null;
  const params = new URLSearchParams({ sl: "auto", tl: language, text, op: "translate" });
  return <><span lang={translated && !showOriginal ? language : source}>{translated && !showOriginal ? translated : text}</span>{" "}
    {translated ? <button type="button" className="translation-action" onClick={() => setShowOriginal(value => !value)}>
      {language === "en" ? (showOriginal ? "Show translation" : "Machine translation · Show original") : (showOriginal ? "查看译文" : "机器翻译 · 查看原文")}
    </button> : <OriginLink className="translation-action" href={`https://translate.google.com/?${params}`}>
      {language === "en" ? "Translate in Google Translate ↗" : "用 Google 翻译查看 ↗"}
    </OriginLink>}</>;
}

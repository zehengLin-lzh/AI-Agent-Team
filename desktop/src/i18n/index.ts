import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "./en.json";
import zh from "./zh.json";

export type LanguageChoice = "system" | "zh" | "en";
const LANG_KEY = "matAgent.language";

export function systemLanguage(): "zh" | "en" {
  return navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export function getLanguageChoice(): LanguageChoice {
  const saved = localStorage.getItem(LANG_KEY);
  return saved === "zh" || saved === "en" ? saved : "system";
}

function apply(choice: LanguageChoice): void {
  const lang = choice === "system" ? systemLanguage() : choice;
  void i18n.changeLanguage(lang);
  document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
}

export function setLanguageChoice(choice: LanguageChoice): void {
  if (choice === "system") localStorage.removeItem(LANG_KEY);
  else localStorage.setItem(LANG_KEY, choice);
  apply(choice);
}

void i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, zh: { translation: zh } },
  lng: "en",
  fallbackLng: "en",
  interpolation: { escapeValue: false },
});
apply(getLanguageChoice());

export default i18n;

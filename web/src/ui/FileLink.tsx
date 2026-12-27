import type { AnchorHTMLAttributes, ImgHTMLAttributes } from "react";
import { auth, openAuthed, saveFile, useAuthedSrc } from "../api/auth";

// в приложении (WebView2) новое окно не открывается: ссылку «в новом окне» сохраняем файлом
const inApp = () => typeof window !== "undefined" && "__TAURI__" in window;

/** Ссылка на файл API: «скачать» — окно «Сохранить как» (saveFile); без токена — обычная ссылка (cookie
 * локальной службы); с токеном (общая служба) — по клику запрос с заголовком, потом показ (PDF, картинки) или
 * сохранение файлом (остальное — см. openAuthed). */
export function FileLink({ href, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return (
    <a
      href={href}
      {...rest}
      onClick={(e) => {
        if (
          (rest.download !== undefined && rest.download !== false) ||
          (inApp() && rest.target === "_blank")
        ) {
          e.preventDefault();
          void saveFile(href, typeof rest.download === "string" ? rest.download : undefined);
          return;
        }
        if (!auth.token()) return;
        e.preventDefault();
        void openAuthed(href, { download: rest.download !== undefined });
      }}
    />
  );
}

/** Картинка из API: с токеном — через blob-адрес запроса с заголовком; onLost — она не пришла или не открылась. */
export function AuthedImg({
  src,
  alt,
  onLost,
  ...rest
}: ImgHTMLAttributes<HTMLImageElement> & { src: string; onLost?: () => void }) {
  const url = useAuthedSrc(src, onLost);
  return url ? <img src={url} alt={alt} onError={onLost} {...rest} /> : null;
}

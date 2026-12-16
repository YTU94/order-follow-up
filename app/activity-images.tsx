import { useLanguage } from "./language";
import { useRef, useState } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, ImageOff, X } from "lucide-react";
import type { Activity } from "../lib/model";
import { OriginLink } from "./feed-ui";

export function ActivityImages({ item }: { item: Activity }) {
  const { t, language } = useLanguage();
  const viewer = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState<number | null>(null);
  const [attempts, setAttempts] = useState<Record<string, "alternate" | "failed">>({});
  const images = item.images ?? [];
  if (!images.length && !item.pendingImages) return null;
  const active = index === null ? undefined : images[index];

  const author = t(item.author);
  function description(i: number) {
    return language === "en" ? `Image ${i + 1} from ${author}` : `${author}的动态配图 ${i + 1}`;
  }

  function imageUrl(url: string) {
    return attempts[url] === "alternate" ? url.replace("https://www.qwer22.com/", "https://qwer22.com/") : url;
  }
  function unavailable(url: string, requested: string) {
    const state = requested === url && url.startsWith("https://www.qwer22.com/") ? "alternate" : "failed";
    setAttempts(previous => previous[url] === "failed" || previous[url] === state ? previous : { ...previous, [url]: state });
  }
  function move(by: number) {
    setIndex(current => ((current ?? 0) + by + images.length) % images.length);
  }

  return <div className="activity-media">
    {images.length > 0 && <div className={images.length === 1 ? "photo-grid single-photo" : "photo-grid"}>
      {images.map((url, i) => attempts[url] === "failed" ? <OriginLink key={url} className="photo-fallback" href={item.url}>
        <ImageOff size={18} />{language === "en" ? `Image ${i + 1} unavailable. View source` : `第 ${i + 1} 张图片暂不可用，查看来源`}
      </OriginLink> : <button type="button" key={url} className="photo-thumb" aria-label={language === "en" ? `Enlarge image ${i + 1} from ${author}` : `放大${author}的第 ${i + 1} 张图片`}
        onClick={() => { setIndex(i); viewer.current?.showModal(); }}>
        <img src={imageUrl(url)} alt={description(i)} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={event => unavailable(url, event.currentTarget.src)} />
      </button>)}
    </div>}
    {!!item.pendingImages && <small className="pending-photos">{language === "en" ? `Images awaiting sync: ${item.pendingImages}` : `${item.pendingImages} 张图片待来源同步`}</small>}
    {images.length > 0 && <dialog ref={viewer} className="photo-viewer" aria-label={t("动态图片预览")} onClose={() => setIndex(null)}
      onClick={event => { if (event.target === event.currentTarget) viewer.current?.close(); }}
      onKeyDown={event => {
        if (images.length > 1 && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
          event.preventDefault();
          move(event.key === "ArrowLeft" ? -1 : 1);
        }
      }}>
      <div className="viewer-frame">
        <header><strong>{author}</strong><span aria-live="polite">{(index ?? 0) + 1} / {images.length}</span>
          <button type="button" autoFocus onClick={() => viewer.current?.close()} aria-label={t("关闭图片预览")}><X size={20} /></button></header>
        {active && (attempts[active] === "failed" ? <OriginLink className="viewer-missing" href={item.url}>{t("图片暂不可用，查看来源")}</OriginLink> :
          <img className="viewer-image" src={imageUrl(active)} alt={description(index ?? 0)} referrerPolicy="no-referrer" onError={event => unavailable(active, event.currentTarget.src)} />)}
        <footer>{images.length > 1 && <><button type="button" onClick={() => move(-1)} aria-label={t("上一张")}><ChevronLeft size={19} /></button>
          <button type="button" onClick={() => move(1)} aria-label={t("下一张")}><ChevronRight size={19} /></button></>}
          {active && attempts[active] !== "failed" && <OriginLink href={imageUrl(active)}>{t("打开原图")} <ArrowUpRight size={15} /></OriginLink>}</footer>
      </div>
    </dialog>}
  </div>;
}

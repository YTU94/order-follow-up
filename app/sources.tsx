import { trackEvent } from "../lib/analytics/client";
import { developerTelegram, officialX, tgChannelUrl } from "../lib/site-config";
import { defaultProfile } from "../lib/site";
import { useLanguage } from "./language";
import { Activity, Clock3, Database, History, ShieldCheck, Layers } from "lucide-react";
import { okxDocs, originPage, profiles, starChannel, xProfile } from "../lib/catalog";
import { OriginLink, Status } from "./feed-ui";

export function Sources() {
  const { t } = useLanguage();
  return <section className="dashboard-section" aria-labelledby="source-title">
    <div className="section-heading"><h2 id="source-title">{t("数据来源与口径")}</h2></div>
    <div className="panel source-matrix">
      <article><span className="icon-tile blue"><Clock3 size={18} /></span><div>
        <h3>{t("更新频率")}</h3>
        <p>{t("通常每分钟检查一次仓位，每 4 分钟检查一次交易历史，每 2 分钟检查一次 X 动态。来源或缓存可能延迟，请以各账户的更新时间为准。")}</p>
        <p>{t("读取失败时会标明快照已过期或数据暂不可用。未公开或缺失的数据不代表空仓。")}</p>
      </div></article>
      <article><span className="icon-tile blue"><History size={18} /></span><div>
        <h3>{t("跟单 · 最新交易记录")}</h3><p>{t("优先使用交易平台公开的跟单记录。开仓时间优先取平台仓位历史，其次用成交数量与持仓核对。无法确认时保留缺失标记。")}</p>
        <div className="source-links">{profiles.map(profile => <OriginLink key={profile.key} href={profile.url}>
          {t(profile.name)} · {t(profile.platform)}
        </OriginLink>)}</div>
      </div><Status tone="blue" text={t("优先来源")} /></article>
      {profiles.some(p => p.okxCode) && <article><span className="icon-tile violet"><Database size={18} /></span><div>
        <h3>{t("OKX 公开带单接口")}</h3><p>{t("优先读取 OKX 官方带单持仓与已结算记录。带单栏目为空时，另行发布的监测记录会标明口径。")}</p>
        <div className="source-links"><OriginLink href={okxDocs}>{t("接口文档")}</OriginLink></div>
      </div><Status tone="blue" text={t("交易所直连")} /></article>}
      <article><span className="icon-tile blue"><Layers size={18} /></span><div>
        <h3>{t("币安公开组合")}</h3><p>{t("读取币安公开组合的收益、最新交易记录和仓位历史。交易员公开持仓时，优先使用币安仓位。")}</p>
        <div className="source-links"><OriginLink href={defaultProfile.url}>{t("查看平台账户")}</OriginLink></div>
      </div><Status tone="blue" text={t("交易所直连")} /></article>
      <article><span className="icon-tile violet"><Layers size={18} /></span><div><h3>{t("公开监测与收益")}</h3><p>{t("币安未公开持仓时，使用可用的公开监测快照。熬鹰币安另有公开交易信号。快照变化按同源数据计算，监测平仓显示检测时间、标记价和浮盈。")}</p>
        <p>{t("推算仓位依据公开成交和仓位历史还原。两次快照之间的交易可能遗漏，估算盈亏可能与实际结算不同。")}</p>
        <div className="source-links"><OriginLink href={originPage}>qwer22 · {t("参考来源")}</OriginLink></div>
      </div><Status tone="blue" text={t("公开页面数据")} /></article>
      <article><span className="icon-tile rose"><Activity size={18} /></span><div>
        <h3>{t("公开动态")}</h3><p>{t("按时间对照实盘交易员的公开发言和仓位变化。公开频道收录熬鹰和 btc星辰的 X 原帖，以及熬鹰发言和禁言群消息。")}</p>
        <div className="source-links"><OriginLink href={xProfile}>{t("熬鹰 X 主页")}</OriginLink><OriginLink href={starChannel.source}>{t("btc星辰 X 主页")}</OriginLink></div>
      </div><Status tone="blue" text={t("原帖索引")} /></article>
      <article><span className="icon-tile violet"><ShieldCheck size={18} /></span><div>
        <h3>{t("风险提示与官方入口")}</h3>
        <p>{t("本站仅整理公开信息，不构成投资建议。历史表现不代表未来收益。")}</p>
        <div className="source-links">
          <OriginLink href={officialX}>{t("官方 X")} · @y_jianking</OriginLink>
          {tgChannelUrl && <OriginLink href={tgChannelUrl} onClick={() => trackEvent({ event: "tg_subscribe_click", location: "sources" })}>{t("官方 Telegram 频道")}</OriginLink>}
          <OriginLink href={developerTelegram}>{t("联系开发者")} · @linyi017</OriginLink>
        </div>
      </div></article>
    </div>
  </section>;
}

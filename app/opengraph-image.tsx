import { siteDescription, siteName } from "../lib/site";
import { shareImage } from "../lib/share-image";

export { shareImageSize as size, shareImageType as contentType } from "../lib/share-image";
export const alt = siteName;

export default function Image() {
  return shareImage({ title: siteName, subtitle: siteDescription, label: "实时监控 · 交易员信号" });
}

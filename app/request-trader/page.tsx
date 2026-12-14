import type { Metadata } from "next";
import { siteName } from "../../lib/site";
import TraderRequestForm from "./trader-request-form";
import "./request.css";

export const metadata: Metadata = {
  title: `申请追踪交易员 | ${siteName}`,
  description: "申请将币安或 OKX 的公开带单账户加入熬鹰仓位观察。",
};

export default function TraderRequestPage() {
  return <TraderRequestForm />;
}

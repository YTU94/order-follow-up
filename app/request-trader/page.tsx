import type { Metadata } from "next";
import { siteName } from "../../lib/site";
import { listTraderRequests } from "../../lib/trader-request-store";
import TraderRequestForm from "./trader-request-form";
import "./request.css";

export const metadata: Metadata = {
  title: `申请追踪交易员 | ${siteName}`,
  description: "申请将币安或 OKX 的公开带单账户加入熬鹰仓位观察。",
};

export const dynamic = "force-dynamic";

export default async function TraderRequestPage() {
  const requests = await listTraderRequests().catch(error => {
    console.warn("Trader request history unavailable", error instanceof Error ? error.name : "UnknownError");
    return null;
  });
  return <TraderRequestForm requests={requests} />;
}

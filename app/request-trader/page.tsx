import type { Metadata } from "next";
import { pageMetadata } from "../../lib/page-metadata";
import { siteName } from "../../lib/site";
import { listTraderRequests } from "../../lib/trader-request-store";
import TraderRequestForm from "./trader-request-form";
import "./request.css";

export const metadata: Metadata = {
  ...pageMetadata("/request-trader", `申请追踪交易员 | ${siteName}`,
    `申请将币安或 OKX 的公开带单账户加入${siteName}。`),
};

export const dynamic = "force-dynamic";

export default async function TraderRequestPage() {
  const requests = await listTraderRequests().catch(error => {
    console.warn("Trader request history unavailable", error instanceof Error ? error.name : "UnknownError");
    return null;
  });
  return <TraderRequestForm requests={requests} />;
}

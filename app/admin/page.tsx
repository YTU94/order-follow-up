import { headers } from "next/headers";
import { isAdmin } from "../../lib/admin/auth";
import { AdminDashboard, Login } from "./dashboard";
import "./admin.css";

export const metadata = { title: "功能巡检", robots: { index: false, follow: false } };

function dashboardLink(config: string | undefined, path: string) {
  const fallback = "https://dash.cloudflare.com/" + path;
  return config?.startsWith("https://dash.cloudflare.com/") ? config : fallback;
}

export default async function AdminPage() {
  if (!await isAdmin(await headers(), process.env)) return <Login />;
  return <AdminDashboard links={{
    Cloudflare: dashboardLink(process.env.ADMIN_CLOUDFLARE_URL, ""),
    D1: dashboardLink(process.env.ADMIN_D1_URL, "?to=/:account/workers/d1"),
    "Web Analytics": dashboardLink(process.env.ADMIN_WEB_ANALYTICS_URL, "?to=/:account/web-analytics"),
  }} />;
}

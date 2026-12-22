import { readFileSync, writeFileSync } from "node:fs";
import { neon } from "@neondatabase/serverless";
import { businessTables } from "./snapshot.mjs";

const functionName = "public.aoying_d1_readonly";
const trigger = "aoying_d1_readonly";
const deviceSequence = "public.notification_device_ids";

function freeze(sql) {
  return [
    sql`SET LOCAL lock_timeout='10s'`,
    sql`LOCK TABLE cf_jobs IN SHARE ROW EXCLUSIVE MODE`,
    sql`DO $hold$ BEGIN
      IF EXISTS(SELECT FROM cf_jobs WHERE owner<>'hold' OR leased_until>now())
        OR EXISTS(SELECT FROM notification_channels WHERE lease_until>now())
        OR EXISTS(SELECT FROM trader_subscriptions WHERE lease_until>now())
        OR EXISTS(SELECT FROM watch_feed WHERE lease_until>now()) THEN
        RAISE EXCEPTION 'Writers are still active';
      END IF;
    END $hold$`,
    sql`CREATE FUNCTION public.aoying_d1_readonly() RETURNS trigger LANGUAGE plpgsql AS $guard$
      BEGIN RAISE EXCEPTION 'PostgreSQL frozen for D1 cutover' USING ERRCODE='25006'; END $guard$`,
    ...businessTables.map(name=>sql.query(`CREATE TRIGGER ${trigger} BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
      ON public."${name}" FOR EACH STATEMENT EXECUTE FUNCTION ${functionName}()`)),
    // The device-id endpoint can allocate a sequence value even when table writes are blocked.
    sql`ALTER SEQUENCE public.notification_device_ids CACHE 1`,
    sql`DO $sequence$ DECLARE last_id bigint; BEGIN
      SELECT last_value INTO last_id FROM public.notification_device_ids;
      IF last_id>=-1 THEN RAISE EXCEPTION 'Device sequence has no active descending range'; END IF;
      EXECUTE format('ALTER SEQUENCE public.notification_device_ids MINVALUE %s',last_id);
    END $sequence$`,
  ];
}

function ownersSql(jobs) {
  const rows=jobs.map(({job,owner})=>{
    if (!/^[a-z][a-z0-9_/-]*$/.test(job) || !["cloudflare","vercel","hold"].includes(owner)) throw Error("Invalid archived job owner");
    return `UPDATE cf_jobs SET owner='${owner}' WHERE job='${job}' AND owner='hold';`;
  });
  return [...rows,"UPDATE d1_cutover SET accepting_writes=1 WHERE id=1 AND accepting_writes=0;", ""].join("\n");
}

if (import.meta.main) {
  const [action,file] = process.argv.slice(2);
  try {
    if (action === "activate-sql") {
      process.stdout.write(ownersSql(JSON.parse(readFileSync(file,"utf8")).jobs));
    } else {
      const url=process.env.NEON_DATABASE_URL ?? process.env.DATABASE_URL_UNPOOLED;
      if (!url) throw Error("Supply the authorized Neon source connection");
      const dsn = new URL(url);
      if (!dsn.hostname.endsWith(".neon.tech") || !dsn.password) throw Error("Unexpected source database");
      const sql=neon(url,{fetchOptions:{cache:"no-store",signal:AbortSignal.timeout(45_000)}});
      if (action === "inspect") {
        const [jobs, [leases], [frozen]] = await sql.transaction([
          sql`SELECT job,owner,state,finished_at FROM cf_jobs ORDER BY job`,
          sql`SELECT (SELECT count(*)::int FROM cf_jobs WHERE leased_until>now()) AS jobs,
            (SELECT count(*)::int FROM notification_channels WHERE lease_until>now()) AS webhooks,
            (SELECT count(*)::int FROM trader_subscriptions WHERE lease_until>now()) AS telegram,
            (SELECT count(*)::int FROM watch_feed WHERE lease_until>now()) AS feeds`,
          sql`SELECT count(*)::int AS guarded FROM pg_trigger WHERE tgname='aoying_d1_readonly' AND NOT tgisinternal`,
        ],{readOnly:true,isolationLevel:"RepeatableRead"});
        console.log(JSON.stringify({jobs,leases,guarded:frozen.guarded}));
      } else if (action === "hold" && file) {
        const [jobs, [device]] = await sql.transaction([
          sql`SELECT job,owner FROM cf_jobs ORDER BY job`,
          sql`SELECT min_value::text,cache_size::text FROM pg_sequences WHERE schemaname='public' AND sequencename='notification_device_ids'`,
        ],{readOnly:true});
        if (!jobs.some(job=>job.owner==="cloudflare") || !jobs.some(job=>job.owner==="vercel") || !device) throw Error("Unexpected current job ownership");
        writeFileSync(file,JSON.stringify({jobs,device}),{mode:0o600,flag:"wx"});
        const [, , updated]=await sql.transaction([sql`SET LOCAL lock_timeout='10s'`,sql`LOCK TABLE cf_jobs IN SHARE ROW EXCLUSIVE MODE`,
          sql`WITH expected AS (SELECT * FROM jsonb_to_recordset(${JSON.stringify(jobs)}::jsonb) AS x(job text,owner text))
          UPDATE cf_jobs SET owner='hold' WHERE (SELECT count(*) FROM cf_jobs)=${jobs.length} AND NOT EXISTS (
            SELECT FROM expected e WHERE NOT EXISTS (SELECT FROM cf_jobs j WHERE j.job=e.job AND j.owner=e.owner)) RETURNING job`]);
        if (updated.length!==jobs.length) throw Error("Job ownership changed during hold");
        console.log(JSON.stringify({held:updated.length}));
      } else if (action === "freeze" && file) {
        const {jobs}=JSON.parse(readFileSync(file,"utf8"));
        if (!jobs.length) throw Error("Job ownership backup unavailable");
        await sql.transaction(freeze(sql));
        console.log(JSON.stringify({guarded:businessTables.length}));
      } else if (action === "resume-source" && file) {
        const {jobs,device}=JSON.parse(readFileSync(file,"utf8"));
        if (!/^-?\d+$/.test(device.min_value) || !/^\d+$/.test(device.cache_size)) throw Error("Invalid sequence backup");
        await sql.transaction([
          sql`SET LOCAL lock_timeout='10s'`,
          ...businessTables.map(name=>sql.query(`DROP TRIGGER IF EXISTS ${trigger} ON public."${name}"`)),
          sql.query(`DROP FUNCTION IF EXISTS ${functionName}()`),
          sql.query(`ALTER SEQUENCE ${deviceSequence} MINVALUE ${device.min_value} CACHE ${device.cache_size}`),
          sql`UPDATE cf_jobs j SET owner=e.owner FROM jsonb_to_recordset(${JSON.stringify(jobs)}::jsonb) AS e(job text,owner text)
            WHERE j.job=e.job AND j.owner='hold'`,
        ]);
        console.log(JSON.stringify({resumed:jobs.length}));
      } else throw Error("Usage: source-control.mjs inspect | hold|freeze|activate-sql|resume-source <ownership-file>");
    }
  } catch (error) {
    console.error(error.code ? `Source control failed (${error.code})` : error.message);
    process.exitCode=1;
  }
}

export { freeze, ownersSql };

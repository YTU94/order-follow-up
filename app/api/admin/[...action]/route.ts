import { adminApi } from "../../../../lib/admin/api.ts";

function handle(request: Request) {
  return adminApi(request, process.env);
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE, handle as OPTIONS };

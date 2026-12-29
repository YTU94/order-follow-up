import { canonicalResponse } from "../../../lib/canonical.ts";

export default {
  fetch(request) {
    return canonicalResponse(request, new URL(request.url)) ?? new Response(null, { status: 404 });
  },
};

/**
 * Open House pages behind FEATURE_OPEN_HOUSE (spec §12): the same rule as the public API routes
 * (config.openHousePublicOn: "1" = everyone, "staff" = a valid gtp_staff cookie, else off).
 * Server components only. Off → the page calls notFound(), indistinguishable from no page.
 */
import { cookies } from "next/headers";
import { openHousePublicOn } from "@/lib/open-house/config";

export async function openHousePageOn(): Promise<boolean> {
  const jar = await cookies();
  return openHousePublicOn({ cookies: { get: (name: string) => jar.get(name) } });
}

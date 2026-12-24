import { NextResponse } from "next/server";
import { getSessionProfile, toPublicProfile } from "@/lib/server/auth";
import { apiError } from "@/lib/server/http";

export async function GET() {
  try {
    const profile = await getSessionProfile();
    if (!profile) {
      return NextResponse.json({ profile: null }, { status: 200 });
    }
    return NextResponse.json({ profile: toPublicProfile(profile) });
  } catch (err) {
    return apiError(err);
  }
}

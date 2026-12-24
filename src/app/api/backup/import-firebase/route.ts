import { NextResponse } from "next/server";
import { requireOwnerSession } from "@/lib/server/auth";
import { withTransaction } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";
import {
  importLegacyCollectionsInTx,
  pullFromFirestore,
  type LegacyImportCollections,
  type ServiceAccountJson,
} from "@/lib/server/firebaseImport";

export async function POST(req: Request) {
  try {
    const { ownerId } = await requireOwnerSession();
    const body = (await req.json()) as {
      mode: "firestore" | "json";
      serviceAccount?: ServiceAccountJson | string;
      sourceOwnerUid?: string;
      data?: LegacyImportCollections;
    };

    let collections: LegacyImportCollections;

    if (body.mode === "firestore") {
      const sa =
        typeof body.serviceAccount === "string"
          ? (JSON.parse(body.serviceAccount) as ServiceAccountJson)
          : body.serviceAccount;

      if (!sa || !sa.project_id || !sa.client_email || !sa.private_key) {
        return badRequest("Provide a valid Firebase Service Account JSON (project_id, client_email, private_key).");
      }

      collections = await pullFromFirestore(sa, body.sourceOwnerUid?.trim() || undefined);
    } else if (body.mode === "json") {
      if (!body.data || typeof body.data !== "object") {
        return badRequest("Provide a valid JSON export payload.");
      }
      collections = body.data;
    } else {
      return badRequest("Unsupported import mode.");
    }

    const imported = await withTransaction((client) =>
      importLegacyCollectionsInTx(client, ownerId, collections, body.sourceOwnerUid?.trim() || undefined)
    );

    return NextResponse.json({ ok: true, imported });
  } catch (err) {
    return apiError(err);
  }
}

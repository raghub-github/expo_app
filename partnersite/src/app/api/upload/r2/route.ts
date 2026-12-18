import { resolveAuthenticatedUser } from '@/lib/auth/assert-store-access';
import { NextRequest, NextResponse } from 'next/server';
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { supabase } from '@/lib/supabase';
import { normalizeR2ObjectKey } from '@/lib/r2';

// ---------- R2 Client ----------
const s3Client = new S3Client({
  region: process.env.R2_REGION || 'auto',
  endpoint: process.env.R2_ENDPOINT,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY!,
    secretAccessKey: process.env.R2_SECRET_KEY!,
  },
});

// ---------- POST Handler ----------
export async function POST(request: NextRequest) {
  try {
    // Uploads write to the shared bucket — signed-in partners only.
    const auth = await resolveAuthenticatedUser();
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    // -------- Validate ENV --------
    if (
      !process.env.R2_BUCKET_NAME ||
      !process.env.R2_PUBLIC_BASE_URL ||
      !process.env.R2_ENDPOINT ||
      !process.env.R2_ACCESS_KEY ||
      !process.env.R2_SECRET_KEY
    ) {
      return NextResponse.json(
        { error: 'R2 environment variables missing' },
        { status: 500 }
      );
    }

    const formData = await request.formData();

    const file = formData.get('file') as File | null;
    const parent = formData.get('parent') as string | null;
    const filename = formData.get('filename') as string | null;
    const menu_item_id = formData.get('menu_item_id') as string | null;

    if (!file) {
      return NextResponse.json(
        { error: 'No file provided' },
        { status: 400 }
      );
    }

    // -------- Build Path --------
    const safeFileName = String(filename || file.name || 'upload').replace(/^\/+/, '');
    const parentTrim = typeof parent === 'string' ? parent.replace(/\/+$/, '') : '';
    const joined = parentTrim ? `${parentTrim}/${safeFileName}` : safeFileName;
    const fullPath = normalizeR2ObjectKey(joined);

    const isTicketAttachment =
      typeof parent === "string" && parent.startsWith("tickets/");

    // -------- Convert File --------
    const buffer = Buffer.from(await file.arrayBuffer());

    // Prefer browser MIME; fall back from filename extension so banner/gallery without type still serve as images.
    const inferContentType = (): string => {
      const t = (file.type || "").trim().toLowerCase();
      if (t && t !== "application/octet-stream") return t;
      const name = String(filename || file.name || "").toLowerCase();
      if (name.endsWith(".png")) return "image/png";
      if (name.endsWith(".webp")) return "image/webp";
      if (name.endsWith(".gif")) return "image/gif";
      if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
      if (name.endsWith(".pdf")) return "application/pdf";
      if (name.endsWith(".csv")) return "text/csv";
      return t || "application/octet-stream";
    };
    const contentType = inferContentType();

    // -------- Upload to R2 --------
    const uploadCommand = new PutObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: fullPath,
      Body: buffer,
      ContentType: contentType,
    });

    await s3Client.send(uploadCommand);

    // Ticket flow stores the key only and serves via /api/attachments/proxy — skip presign (faster, no extra S3 round trip).
    let signedUrl: string | null = null;
    if (!isTicketAttachment) {
      const getObjectCommand = new GetObjectCommand({
        Bucket: process.env.R2_BUCKET_NAME,
        Key: fullPath,
      });
      signedUrl = await getSignedUrl(s3Client as unknown as Parameters<typeof getSignedUrl>[0], getObjectCommand, {
        expiresIn: 60 * 60 * 24 * 7,
      }); // 7 days
    }

    // -------- Update Supabase (Optional) --------
    // Only update DB when parent is a known flow that uses a table we have (e.g. tickets).
    // Menu items (parent 'menuitems') and categories use their own APIs to save the returned key.
    // The table 'menu_items' does not exist in this schema; avoid touching it.
    const isTicketFlow = typeof parent === 'string' && parent.startsWith('tickets/');
    if (menu_item_id && isTicketFlow) {
      const getForMenu = new GetObjectCommand({
        Bucket: process.env.R2_BUCKET_NAME,
        Key: fullPath,
      });
      const menuImageUrl = await getSignedUrl(s3Client as unknown as Parameters<typeof getSignedUrl>[0], getForMenu, {
        expiresIn: 60 * 60 * 24 * 7,
      });
      const { error } = await supabase
        .from('menu_items')
        .update({
          image_url: menuImageUrl,
          updated_at: new Date().toISOString(),
        })
        .eq('item_id', menu_item_id);

      if (error) {
        console.error('Supabase update failed:', error);
        return NextResponse.json(
          {
            error: 'Upload succeeded but DB update failed',
            details: error.message,
          },
          { status: 500 }
        );
      }
    }

    // -------- Success --------
    return NextResponse.json({
      success: true,
      url: isTicketAttachment ? fullPath : (signedUrl as string),
      path: fullPath,
      key: fullPath, // Always return key for future signed URL generation
      ...(isTicketAttachment ? { key: fullPath } : {}),
    });

  } catch (err: any) {
    console.error('Upload Error:', err);
    return NextResponse.json(
      {
        error: 'Upload failed',
        details: err?.message || 'Unknown error',
      },
      { status: 500 }
    );
  }
}

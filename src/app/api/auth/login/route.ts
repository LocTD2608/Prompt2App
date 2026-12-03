import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateAdmin, buildSessionCookie } from "@/lib/auth/session-auth";
import { signSessionToken } from "@/lib/auth/token";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LoginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

export async function POST(req: Request): Promise<Response> {
  let body: z.infer<typeof LoginSchema>;
  try {
    body = LoginSchema.parse(await req.json());
  } catch {
    return NextResponse.json(
      { error: "Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu." },
      { status: 400 },
    );
  }

  const actor = authenticateAdmin(body.username.trim(), body.password);
  if (!actor) {
    return NextResponse.json(
      { error: "Tên đăng nhập hoặc mật khẩu không đúng." },
      { status: 401 },
    );
  }

  const token = await signSessionToken(actor, 60 * 60 * 24);
  const res = NextResponse.json({ ok: true, actor });
  res.headers.append("Set-Cookie", buildSessionCookie(token, 60 * 60 * 24));
  return res;
}

import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth0";
import { backendFetch } from "@/lib/backend";

export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json(
      { error: "Please log in to checkout." },
      { status: 401 },
    );
  }

  const body = await req.json().catch(() => null);

  try {
    const res = await backendFetch("/v1/checkout", {
      method: "POST",
      body: JSON.stringify(body ?? {}),
    });
    const data = (await res.json().catch(() => ({}))) as {
      url?: string;
      error?: string;
    };

    if (!res.ok || !data.url) {
      return NextResponse.json(
        { error: data.error ?? "Could not start checkout. Please try again." },
        { status: res.ok ? 502 : res.status },
      );
    }
    return NextResponse.json({ url: data.url });
  } catch (err) {
    console.error("Checkout request to backend failed:", err);
    return NextResponse.json(
      { error: "Could not start checkout. Please try again." },
      { status: 503 },
    );
  }
}

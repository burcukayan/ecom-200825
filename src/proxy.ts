import { NextRequest, NextResponse } from "next/server";
import { AccessTokenError } from "@auth0/nextjs-auth0/errors";
import { auth0 } from "./lib/auth0";

export async function proxy(request: NextRequest) {
  const authResponse = await auth0.middleware(request);

  if (request.nextUrl.pathname.startsWith("/auth")) return authResponse;

  const session = await auth0.getSession(request);
  if (session) {
         try {
      await auth0.getAccessToken(request, authResponse);
    } catch (error) {
      if (!(error instanceof AccessTokenError)) {
        console.error(
          "Unexpected error while refreshing the access token:",
          error,
        );
        return authResponse;
      }

      console.warn("Access token could not be refreshed:", error.code);
      return handleExpiredSession(request);
    }
  }

  return authResponse;
}

function handleExpiredSession(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (pathname.startsWith("/api") || request.method !== "GET") {
    return NextResponse.json(
      { error: "Your session has expired. Please log in again." },
      { status: 401 },
    );
  }

  const loginUrl = new URL("/auth/login", request.url);
  loginUrl.searchParams.set("returnTo", `${pathname}${search}`);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt).*)",
  ],
};

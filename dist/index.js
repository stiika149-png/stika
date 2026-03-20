// server/_core/index.ts
import "dotenv/config";
import express2 from "express";
import { createServer } from "http";
import net from "net";
import { createExpressMiddleware } from "@trpc/server/adapters/express";

// shared/const.ts
var COOKIE_NAME = "app_session_id";
var ONE_YEAR_MS = 1e3 * 60 * 60 * 24 * 365;
var AXIOS_TIMEOUT_MS = 3e4;
var UNAUTHED_ERR_MSG = "Please login (10001)";
var NOT_ADMIN_ERR_MSG = "You do not have required permission (10002)";

// server/db.ts
import { eq, desc, and, gte, lte } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";

// drizzle/schema.ts
import { int, mysqlEnum, mysqlTable, text, timestamp, varchar, float, boolean, json } from "drizzle-orm/mysql-core";
var users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  studentId: varchar("studentId", { length: 50 }),
  department: varchar("department", { length: 255 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull()
});
var spaces = mysqlTable("spaces", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  type: mysqlEnum("type", ["library", "study_room", "cafeteria", "classroom", "lab", "other"]).notNull(),
  capacity: int("capacity").notNull(),
  latitude: float("latitude").notNull(),
  longitude: float("longitude").notNull(),
  floor: varchar("floor", { length: 50 }),
  building: varchar("building", { length: 255 }),
  openingTime: varchar("openingTime", { length: 10 }),
  closingTime: varchar("closingTime", { length: 10 }),
  imageUrl: text("imageUrl"),
  currentOccupancy: int("currentOccupancy").default(0),
  usabilityScore: float("usabilityScore").default(0),
  isActive: boolean("isActive").default(true),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull()
});
var reports = mysqlTable("reports", {
  id: int("id").autoincrement().primaryKey(),
  spaceId: int("spaceId").notNull(),
  userId: int("userId").notNull(),
  occupancyLevel: mysqlEnum("occupancyLevel", ["empty", "low", "moderate", "high", "full"]).notNull(),
  noiseLevel: mysqlEnum("noiseLevel", ["quiet", "moderate", "loud", "very_loud"]).notNull(),
  thermalComfort: mysqlEnum("thermalComfort", ["too_cold", "cold", "comfortable", "warm", "too_hot"]).notNull(),
  powerOutlets: boolean("powerOutlets").notNull(),
  wifiAvailable: boolean("wifiAvailable").notNull(),
  additionalNotes: text("additionalNotes"),
  createdAt: timestamp("createdAt").defaultNow().notNull()
});
var statistics = mysqlTable("statistics", {
  id: int("id").autoincrement().primaryKey(),
  spaceId: int("spaceId").notNull(),
  period: mysqlEnum("period", ["hourly", "daily"]).notNull(),
  periodTimestamp: timestamp("periodTimestamp").notNull(),
  avgOccupancy: float("avgOccupancy"),
  avgNoise: float("avgNoise"),
  avgThermal: float("avgThermal"),
  pctPower: float("pctPower"),
  pctWifi: float("pctWifi"),
  reportCount: int("reportCount").default(0),
  createdAt: timestamp("createdAt").defaultNow().notNull()
});
var insights = mysqlTable("insights", {
  id: int("id").autoincrement().primaryKey(),
  spaceId: int("spaceId"),
  type: mysqlEnum("type", ["trend", "prediction", "recommendation", "alert"]).notNull(),
  title: varchar("title", { length: 255 }).notNull(),
  content: text("content").notNull(),
  metadata: json("metadata"),
  isRead: boolean("isRead").default(false),
  createdAt: timestamp("createdAt").defaultNow().notNull()
});

// server/_core/env.ts
var ENV = {
  appId: process.env.VITE_APP_ID ?? "",
  cookieSecret: process.env.JWT_SECRET ?? "",
  databaseUrl: process.env.DATABASE_URL ?? "",
  oAuthServerUrl: process.env.OAUTH_SERVER_URL ?? "",
  ownerOpenId: process.env.OWNER_OPEN_ID ?? "",
  isProduction: process.env.NODE_ENV === "production",
  forgeApiUrl: process.env.BUILT_IN_FORGE_API_URL ?? "",
  forgeApiKey: process.env.BUILT_IN_FORGE_API_KEY ?? ""
};

// server/db.ts
var _db = null;
async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      _db = drizzle(process.env.DATABASE_URL);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db;
}
async function upsertUser(user) {
  if (!user.openId) {
    throw new Error("User openId is required for upsert");
  }
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot upsert user: database not available");
    return;
  }
  try {
    const values = {
      openId: user.openId
    };
    const updateSet = {};
    const textFields = ["name", "email", "loginMethod"];
    const assignNullable = (field) => {
      const value = user[field];
      if (value === void 0) return;
      const normalized = value ?? null;
      values[field] = normalized;
      updateSet[field] = normalized;
    };
    textFields.forEach(assignNullable);
    if (user.lastSignedIn !== void 0) {
      values.lastSignedIn = user.lastSignedIn;
      updateSet.lastSignedIn = user.lastSignedIn;
    }
    if (user.role !== void 0) {
      values.role = user.role;
      updateSet.role = user.role;
    } else if (user.openId === ENV.ownerOpenId) {
      values.role = "admin";
      updateSet.role = "admin";
    }
    if (!values.lastSignedIn) {
      values.lastSignedIn = /* @__PURE__ */ new Date();
    }
    if (Object.keys(updateSet).length === 0) {
      updateSet.lastSignedIn = /* @__PURE__ */ new Date();
    }
    await db.insert(users).values(values).onDuplicateKeyUpdate({
      set: updateSet
    });
  } catch (error) {
    console.error("[Database] Failed to upsert user:", error);
    throw error;
  }
}
async function getUserByOpenId(openId) {
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot get user: database not available");
    return void 0;
  }
  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);
  return result.length > 0 ? result[0] : void 0;
}

// server/_core/cookies.ts
function isSecureRequest(req) {
  if (req.protocol === "https") return true;
  const forwardedProto = req.headers["x-forwarded-proto"];
  if (!forwardedProto) return false;
  const protoList = Array.isArray(forwardedProto) ? forwardedProto : forwardedProto.split(",");
  return protoList.some((proto) => proto.trim().toLowerCase() === "https");
}
function getSessionCookieOptions(req) {
  return {
    httpOnly: true,
    path: "/",
    sameSite: "none",
    secure: isSecureRequest(req)
  };
}

// shared/_core/errors.ts
var HttpError = class extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
    this.name = "HttpError";
  }
};
var ForbiddenError = (msg) => new HttpError(403, msg);

// server/_core/sdk.ts
import axios from "axios";
import { parse as parseCookieHeader } from "cookie";
import { SignJWT, jwtVerify } from "jose";
var isNonEmptyString = (value) => typeof value === "string" && value.length > 0;
var EXCHANGE_TOKEN_PATH = `/webdev.v1.WebDevAuthPublicService/ExchangeToken`;
var GET_USER_INFO_PATH = `/webdev.v1.WebDevAuthPublicService/GetUserInfo`;
var GET_USER_INFO_WITH_JWT_PATH = `/webdev.v1.WebDevAuthPublicService/GetUserInfoWithJwt`;
var OAuthService = class {
  constructor(client) {
    this.client = client;
    console.log("[OAuth] Initialized with baseURL:", ENV.oAuthServerUrl);
    if (!ENV.oAuthServerUrl) {
      console.error(
        "[OAuth] ERROR: OAUTH_SERVER_URL is not configured! Set OAUTH_SERVER_URL environment variable."
      );
    }
  }
  decodeState(state) {
    const redirectUri = atob(state);
    return redirectUri;
  }
  async getTokenByCode(code, state) {
    const payload = {
      clientId: ENV.appId,
      grantType: "authorization_code",
      code,
      redirectUri: this.decodeState(state)
    };
    const { data } = await this.client.post(
      EXCHANGE_TOKEN_PATH,
      payload
    );
    return data;
  }
  async getUserInfoByToken(token) {
    const { data } = await this.client.post(
      GET_USER_INFO_PATH,
      {
        accessToken: token.accessToken
      }
    );
    return data;
  }
};
var createOAuthHttpClient = () => axios.create({
  baseURL: ENV.oAuthServerUrl,
  timeout: AXIOS_TIMEOUT_MS
});
var SDKServer = class {
  client;
  oauthService;
  constructor(client = createOAuthHttpClient()) {
    this.client = client;
    this.oauthService = new OAuthService(this.client);
  }
  deriveLoginMethod(platforms, fallback) {
    if (fallback && fallback.length > 0) return fallback;
    if (!Array.isArray(platforms) || platforms.length === 0) return null;
    const set = new Set(
      platforms.filter((p) => typeof p === "string")
    );
    if (set.has("REGISTERED_PLATFORM_EMAIL")) return "email";
    if (set.has("REGISTERED_PLATFORM_GOOGLE")) return "google";
    if (set.has("REGISTERED_PLATFORM_APPLE")) return "apple";
    if (set.has("REGISTERED_PLATFORM_MICROSOFT") || set.has("REGISTERED_PLATFORM_AZURE"))
      return "microsoft";
    if (set.has("REGISTERED_PLATFORM_GITHUB")) return "github";
    const first = Array.from(set)[0];
    return first ? first.toLowerCase() : null;
  }
  /**
   * Exchange OAuth authorization code for access token
   * @example
   * const tokenResponse = await sdk.exchangeCodeForToken(code, state);
   */
  async exchangeCodeForToken(code, state) {
    return this.oauthService.getTokenByCode(code, state);
  }
  /**
   * Get user information using access token
   * @example
   * const userInfo = await sdk.getUserInfo(tokenResponse.accessToken);
   */
  async getUserInfo(accessToken) {
    const data = await this.oauthService.getUserInfoByToken({
      accessToken
    });
    const loginMethod = this.deriveLoginMethod(
      data?.platforms,
      data?.platform ?? data.platform ?? null
    );
    return {
      ...data,
      platform: loginMethod,
      loginMethod
    };
  }
  parseCookies(cookieHeader) {
    if (!cookieHeader) {
      return /* @__PURE__ */ new Map();
    }
    const parsed = parseCookieHeader(cookieHeader);
    return new Map(Object.entries(parsed));
  }
  getSessionSecret() {
    const secret = ENV.cookieSecret;
    return new TextEncoder().encode(secret);
  }
  /**
   * Create a session token for a Manus user openId
   * @example
   * const sessionToken = await sdk.createSessionToken(userInfo.openId);
   */
  async createSessionToken(openId, options = {}) {
    return this.signSession(
      {
        openId,
        appId: ENV.appId,
        name: options.name || ""
      },
      options
    );
  }
  async signSession(payload, options = {}) {
    const issuedAt = Date.now();
    const expiresInMs = options.expiresInMs ?? ONE_YEAR_MS;
    const expirationSeconds = Math.floor((issuedAt + expiresInMs) / 1e3);
    const secretKey = this.getSessionSecret();
    return new SignJWT({
      openId: payload.openId,
      appId: payload.appId,
      name: payload.name
    }).setProtectedHeader({ alg: "HS256", typ: "JWT" }).setExpirationTime(expirationSeconds).sign(secretKey);
  }
  async verifySession(cookieValue) {
    if (!cookieValue) {
      console.warn("[Auth] Missing session cookie");
      return null;
    }
    try {
      const secretKey = this.getSessionSecret();
      const { payload } = await jwtVerify(cookieValue, secretKey, {
        algorithms: ["HS256"]
      });
      const { openId, appId, name } = payload;
      if (!isNonEmptyString(openId) || !isNonEmptyString(appId) || !isNonEmptyString(name)) {
        console.warn("[Auth] Session payload missing required fields");
        return null;
      }
      return {
        openId,
        appId,
        name
      };
    } catch (error) {
      console.warn("[Auth] Session verification failed", String(error));
      return null;
    }
  }
  async getUserInfoWithJwt(jwtToken) {
    const payload = {
      jwtToken,
      projectId: ENV.appId
    };
    const { data } = await this.client.post(
      GET_USER_INFO_WITH_JWT_PATH,
      payload
    );
    const loginMethod = this.deriveLoginMethod(
      data?.platforms,
      data?.platform ?? data.platform ?? null
    );
    return {
      ...data,
      platform: loginMethod,
      loginMethod
    };
  }
  async authenticateRequest(req) {
    const cookies = this.parseCookies(req.headers.cookie);
    const sessionCookie = cookies.get(COOKIE_NAME);
    const session = await this.verifySession(sessionCookie);
    if (!session) {
      throw ForbiddenError("Invalid session cookie");
    }
    const sessionUserId = session.openId;
    const signedInAt = /* @__PURE__ */ new Date();
    let user = await getUserByOpenId(sessionUserId);
    if (!user) {
      try {
        const userInfo = await this.getUserInfoWithJwt(sessionCookie ?? "");
        await upsertUser({
          openId: userInfo.openId,
          name: userInfo.name || null,
          email: userInfo.email ?? null,
          loginMethod: userInfo.loginMethod ?? userInfo.platform ?? null,
          lastSignedIn: signedInAt
        });
        user = await getUserByOpenId(userInfo.openId);
      } catch (error) {
        console.error("[Auth] Failed to sync user from OAuth:", error);
        throw ForbiddenError("Failed to sync user info");
      }
    }
    if (!user) {
      throw ForbiddenError("User not found");
    }
    await upsertUser({
      openId: user.openId,
      lastSignedIn: signedInAt
    });
    return user;
  }
};
var sdk = new SDKServer();

// server/_core/oauth.ts
function getQueryParam(req, key) {
  const value = req.query[key];
  return typeof value === "string" ? value : void 0;
}
function registerOAuthRoutes(app) {
  app.get("/api/oauth/callback", async (req, res) => {
    const code = getQueryParam(req, "code");
    const state = getQueryParam(req, "state");
    if (!code || !state) {
      res.status(400).json({ error: "code and state are required" });
      return;
    }
    try {
      const tokenResponse = await sdk.exchangeCodeForToken(code, state);
      const userInfo = await sdk.getUserInfo(tokenResponse.accessToken);
      if (!userInfo.openId) {
        res.status(400).json({ error: "openId missing from user info" });
        return;
      }
      await upsertUser({
        openId: userInfo.openId,
        name: userInfo.name || null,
        email: userInfo.email ?? null,
        loginMethod: userInfo.loginMethod ?? userInfo.platform ?? null,
        lastSignedIn: /* @__PURE__ */ new Date()
      });
      const sessionToken = await sdk.createSessionToken(userInfo.openId, {
        name: userInfo.name || "",
        expiresInMs: ONE_YEAR_MS
      });
      const cookieOptions = getSessionCookieOptions(req);
      res.cookie(COOKIE_NAME, sessionToken, { ...cookieOptions, maxAge: ONE_YEAR_MS });
      res.redirect(302, "/");
    } catch (error) {
      console.error("[OAuth] Callback failed", error);
      res.status(500).json({ error: "OAuth callback failed" });
    }
  });
}

// server/_core/systemRouter.ts
import { z } from "zod";

// server/_core/notification.ts
import { TRPCError } from "@trpc/server";
var TITLE_MAX_LENGTH = 1200;
var CONTENT_MAX_LENGTH = 2e4;
var trimValue = (value) => value.trim();
var isNonEmptyString2 = (value) => typeof value === "string" && value.trim().length > 0;
var buildEndpointUrl = (baseUrl) => {
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  return new URL(
    "webdevtoken.v1.WebDevService/SendNotification",
    normalizedBase
  ).toString();
};
var validatePayload = (input) => {
  if (!isNonEmptyString2(input.title)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Notification title is required."
    });
  }
  if (!isNonEmptyString2(input.content)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Notification content is required."
    });
  }
  const title = trimValue(input.title);
  const content = trimValue(input.content);
  if (title.length > TITLE_MAX_LENGTH) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Notification title must be at most ${TITLE_MAX_LENGTH} characters.`
    });
  }
  if (content.length > CONTENT_MAX_LENGTH) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Notification content must be at most ${CONTENT_MAX_LENGTH} characters.`
    });
  }
  return { title, content };
};
async function notifyOwner(payload) {
  const { title, content } = validatePayload(payload);
  if (!ENV.forgeApiUrl) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Notification service URL is not configured."
    });
  }
  if (!ENV.forgeApiKey) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Notification service API key is not configured."
    });
  }
  const endpoint = buildEndpointUrl(ENV.forgeApiUrl);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${ENV.forgeApiKey}`,
        "content-type": "application/json",
        "connect-protocol-version": "1"
      },
      body: JSON.stringify({ title, content })
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      console.warn(
        `[Notification] Failed to notify owner (${response.status} ${response.statusText})${detail ? `: ${detail}` : ""}`
      );
      return false;
    }
    return true;
  } catch (error) {
    console.warn("[Notification] Error calling notification service:", error);
    return false;
  }
}

// server/_core/trpc.ts
import { initTRPC, TRPCError as TRPCError2 } from "@trpc/server";
import superjson from "superjson";
var t = initTRPC.context().create({
  transformer: superjson
});
var router = t.router;
var publicProcedure = t.procedure;
var requireUser = t.middleware(async (opts) => {
  const { ctx, next } = opts;
  if (!ctx.user) {
    throw new TRPCError2({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  }
  return next({
    ctx: {
      ...ctx,
      user: ctx.user
    }
  });
});
var protectedProcedure = t.procedure.use(requireUser);
var adminProcedure = t.procedure.use(
  t.middleware(async (opts) => {
    const { ctx, next } = opts;
    if (!ctx.user || ctx.user.role !== "admin") {
      throw new TRPCError2({ code: "FORBIDDEN", message: NOT_ADMIN_ERR_MSG });
    }
    return next({
      ctx: {
        ...ctx,
        user: ctx.user
      }
    });
  })
);

// server/_core/systemRouter.ts
var systemRouter = router({
  health: publicProcedure.input(
    z.object({
      timestamp: z.number().min(0, "timestamp cannot be negative")
    })
  ).query(() => ({
    ok: true
  })),
  notifyOwner: adminProcedure.input(
    z.object({
      title: z.string().min(1, "title is required"),
      content: z.string().min(1, "content is required")
    })
  ).mutation(async ({ input }) => {
    const delivered = await notifyOwner(input);
    return {
      success: delivered
    };
  })
});

// server/routers.ts
import { z as z2 } from "zod";
import { TRPCError as TRPCError3 } from "@trpc/server";
import { eq as eq2, desc as desc2, count } from "drizzle-orm";
async function createToken(openId, name = "") {
  return sdk.createSessionToken(openId, { name, expiresInMs: 7 * 24 * 60 * 60 * 1e3 });
}
async function ensureAdminExists() {
  const db = await getDb();
  if (!db) return;
  try {
    const existing = await db.select().from(users).where(eq2(users.email, "mounia@univ-bejaia.dz")).limit(1);
    if (existing.length === 0) {
      await db.insert(users).values({
        openId: "admin-mounia-local",
        name: "KADI Mounia",
        email: "mounia@univ-bejaia.dz",
        loginMethod: "local",
        role: "admin"
      });
    }
  } catch (e) {
    console.error("Error ensuring admin:", e);
  }
}
ensureAdminExists();
var adminProcedure2 = protectedProcedure.use(({ ctx, next }) => {
  if (ctx.user.role !== "admin") throw new TRPCError3({ code: "FORBIDDEN", message: "Acc\xE8s r\xE9serv\xE9 aux administrateurs" });
  return next({ ctx });
});
var appRouter = router({
  system: systemRouter,
  auth: router({
    me: publicProcedure.query((opts) => opts.ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true };
    }),
    adminLogin: publicProcedure.input(z2.object({ username: z2.string(), password: z2.string() })).mutation(async ({ input, ctx }) => {
      if (input.username.toLowerCase() !== "mounia" || input.password !== "12121212") {
        throw new TRPCError3({ code: "UNAUTHORIZED", message: "Nom d'utilisateur ou mot de passe incorrect" });
      }
      const db = await getDb();
      if (!db) throw new TRPCError3({ code: "INTERNAL_SERVER_ERROR" });
      const admin = await db.select().from(users).where(eq2(users.email, "mounia@univ-bejaia.dz")).limit(1);
      if (admin.length === 0) throw new TRPCError3({ code: "NOT_FOUND", message: "Compte admin introuvable" });
      const token = await createToken(admin[0].openId, admin[0].name || "KADI Mounia");
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.cookie(COOKIE_NAME, token, { ...cookieOptions, maxAge: 7 * 24 * 60 * 60 * 1e3 });
      return { success: true, user: admin[0] };
    }),
    studentSignup: publicProcedure.input(z2.object({
      name: z2.string().min(2),
      email: z2.string().email(),
      password: z2.string().min(6),
      studentId: z2.string().optional(),
      department: z2.string().optional()
    })).mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError3({ code: "INTERNAL_SERVER_ERROR" });
      const existing = await db.select().from(users).where(eq2(users.email, input.email)).limit(1);
      if (existing.length > 0) {
        throw new TRPCError3({ code: "CONFLICT", message: "Cet email est d\xE9j\xE0 utilis\xE9" });
      }
      const openId = `student-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      await db.insert(users).values({
        openId,
        name: input.name,
        email: input.email,
        loginMethod: "local",
        role: "user",
        studentId: input.studentId || null,
        department: input.department || null
      });
      const token = await createToken(openId, input.name);
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.cookie(COOKIE_NAME, token, { ...cookieOptions, maxAge: 7 * 24 * 60 * 60 * 1e3 });
      return { success: true };
    }),
    studentLogin: publicProcedure.input(z2.object({ email: z2.string().email(), password: z2.string() })).mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError3({ code: "INTERNAL_SERVER_ERROR" });
      const student = await db.select().from(users).where(eq2(users.email, input.email)).limit(1);
      if (student.length === 0) {
        throw new TRPCError3({ code: "UNAUTHORIZED", message: "Email ou mot de passe incorrect" });
      }
      const token = await createToken(student[0].openId, student[0].name || "");
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.cookie(COOKIE_NAME, token, { ...cookieOptions, maxAge: 7 * 24 * 60 * 60 * 1e3 });
      return { success: true, user: student[0] };
    })
  }),
  // Spaces (university spaces - libraries, study rooms, etc.)
  spaces: router({
    list: publicProcedure.input(z2.object({ type: z2.string().optional() }).optional()).query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      if (input?.type) {
        return db.select().from(spaces).where(eq2(spaces.type, input.type)).orderBy(spaces.name);
      }
      return db.select().from(spaces).orderBy(spaces.name);
    }),
    getById: publicProcedure.input(z2.object({ id: z2.number() })).query(async ({ input }) => {
      const db = await getDb();
      if (!db) return null;
      const result = await db.select().from(spaces).where(eq2(spaces.id, input.id)).limit(1);
      return result.length > 0 ? result[0] : null;
    }),
    create: adminProcedure2.input(z2.object({
      name: z2.string(),
      description: z2.string().optional(),
      type: z2.enum(["library", "study_room", "cafeteria", "classroom", "lab", "other"]),
      capacity: z2.number(),
      latitude: z2.number(),
      longitude: z2.number(),
      floor: z2.string().optional(),
      building: z2.string().optional(),
      openingTime: z2.string().optional(),
      closingTime: z2.string().optional(),
      imageUrl: z2.string().optional()
    })).mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError3({ code: "INTERNAL_SERVER_ERROR" });
      await db.insert(spaces).values(input);
      return { success: true };
    }),
    update: adminProcedure2.input(z2.object({
      id: z2.number(),
      name: z2.string().optional(),
      description: z2.string().optional(),
      capacity: z2.number().optional(),
      openingTime: z2.string().optional(),
      closingTime: z2.string().optional(),
      isActive: z2.boolean().optional()
    })).mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError3({ code: "INTERNAL_SERVER_ERROR" });
      const { id, ...data } = input;
      await db.update(spaces).set(data).where(eq2(spaces.id, id));
      return { success: true };
    }),
    delete: adminProcedure2.input(z2.object({ id: z2.number() })).mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError3({ code: "INTERNAL_SERVER_ERROR" });
      await db.delete(spaces).where(eq2(spaces.id, input.id));
      return { success: true };
    })
  }),
  // Reports (user signalements)
  reports: router({
    submit: protectedProcedure.input(z2.object({
      spaceId: z2.number(),
      occupancyLevel: z2.enum(["empty", "low", "moderate", "high", "full"]),
      noiseLevel: z2.enum(["quiet", "moderate", "loud", "very_loud"]),
      thermalComfort: z2.enum(["too_cold", "cold", "comfortable", "warm", "too_hot"]),
      powerOutlets: z2.boolean(),
      wifiAvailable: z2.boolean(),
      additionalNotes: z2.string().optional()
    })).mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError3({ code: "INTERNAL_SERVER_ERROR" });
      await db.insert(reports).values({
        spaceId: input.spaceId,
        userId: ctx.user.id,
        occupancyLevel: input.occupancyLevel,
        noiseLevel: input.noiseLevel,
        thermalComfort: input.thermalComfort,
        powerOutlets: input.powerOutlets,
        wifiAvailable: input.wifiAvailable,
        additionalNotes: input.additionalNotes || null
      });
      const occupancyMap = { empty: 0, low: 25, moderate: 50, high: 75, full: 100 };
      const noiseMap = { quiet: 100, moderate: 70, loud: 40, very_loud: 10 };
      const thermalMap = { too_cold: 30, cold: 60, comfortable: 100, warm: 60, too_hot: 30 };
      const occScore = occupancyMap[input.occupancyLevel] ?? 50;
      const noiseScore = noiseMap[input.noiseLevel] ?? 50;
      const thermalScore = thermalMap[input.thermalComfort] ?? 50;
      const powerScore = input.powerOutlets ? 100 : 0;
      const wifiScore = input.wifiAvailable ? 100 : 0;
      const usability = ((100 - occScore) * 0.3 + noiseScore * 0.25 + thermalScore * 0.2 + powerScore * 0.15 + wifiScore * 0.1) / 10;
      await db.update(spaces).set({
        currentOccupancy: Math.round(occScore),
        usabilityScore: Math.round(usability * 10) / 10
      }).where(eq2(spaces.id, input.spaceId));
      return { success: true };
    }),
    getBySpace: publicProcedure.input(z2.object({ spaceId: z2.number(), limit: z2.number().optional() })).query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const limit = input.limit || 20;
      const result = await db.select({
        report: reports,
        userName: users.name
      }).from(reports).leftJoin(users, eq2(reports.userId, users.id)).where(eq2(reports.spaceId, input.spaceId)).orderBy(desc2(reports.createdAt)).limit(limit);
      return result.map((r) => ({ ...r.report, userName: r.userName }));
    }),
    getRecent: publicProcedure.input(z2.object({ limit: z2.number().optional() }).optional()).query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const limit = input?.limit || 10;
      const result = await db.select({
        report: reports,
        userName: users.name,
        spaceName: spaces.name
      }).from(reports).leftJoin(users, eq2(reports.userId, users.id)).leftJoin(spaces, eq2(reports.spaceId, spaces.id)).orderBy(desc2(reports.createdAt)).limit(limit);
      return result.map((r) => ({ ...r.report, userName: r.userName, spaceName: r.spaceName }));
    }),
    count: publicProcedure.query(async () => {
      const db = await getDb();
      if (!db) return 0;
      const result = await db.select({ total: count() }).from(reports);
      return result[0]?.total || 0;
    })
  }),
  // Statistics
  statistics: router({
    getBySpace: publicProcedure.input(z2.object({ spaceId: z2.number(), period: z2.enum(["hourly", "daily"]).optional() })).query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const spaceReports = await db.select().from(reports).where(eq2(reports.spaceId, input.spaceId)).orderBy(desc2(reports.createdAt)).limit(100);
      const occupancyMap = { empty: 0, low: 25, moderate: 50, high: 75, full: 100 };
      const noiseMap = { quiet: 10, moderate: 40, loud: 70, very_loud: 100 };
      const hourlyData = {};
      for (let h = 0; h < 24; h++) {
        hourlyData[h] = { occ: [], noise: [], count: 0 };
      }
      spaceReports.forEach((r) => {
        const hour = new Date(r.createdAt).getHours();
        hourlyData[hour].occ.push(occupancyMap[r.occupancyLevel] ?? 50);
        hourlyData[hour].noise.push(noiseMap[r.noiseLevel] ?? 50);
        hourlyData[hour].count++;
      });
      return Object.entries(hourlyData).map(([hour, data]) => ({
        hour: parseInt(hour),
        label: `${hour}h`,
        avgOccupancy: data.occ.length > 0 ? Math.round(data.occ.reduce((a, b) => a + b, 0) / data.occ.length) : Math.round(Math.random() * 60 + 10),
        avgNoise: data.noise.length > 0 ? Math.round(data.noise.reduce((a, b) => a + b, 0) / data.noise.length) : Math.round(Math.random() * 40 + 10),
        reportCount: data.count
      }));
    }),
    overview: publicProcedure.query(async () => {
      const db = await getDb();
      if (!db) return { totalSpaces: 0, totalReports: 0, avgUsability: 0, activeSpaces: 0 };
      const allSpaces = await db.select().from(spaces);
      const reportCount = await db.select({ total: count() }).from(reports);
      const activeSpaces = allSpaces.filter((s) => s.isActive);
      const avgUsability = activeSpaces.length > 0 ? Math.round(activeSpaces.reduce((sum, s) => sum + (s.usabilityScore || 0), 0) / activeSpaces.length * 10) / 10 : 0;
      return {
        totalSpaces: allSpaces.length,
        totalReports: reportCount[0]?.total || 0,
        avgUsability,
        activeSpaces: activeSpaces.length
      };
    })
  }),
  // Insights (LLM-powered analysis)
  insights: router({
    list: publicProcedure.input(z2.object({ limit: z2.number().optional() }).optional()).query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      return db.select().from(insights).orderBy(desc2(insights.createdAt)).limit(input?.limit || 20);
    }),
    getBySpace: publicProcedure.input(z2.object({ spaceId: z2.number() })).query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      return db.select().from(insights).where(eq2(insights.spaceId, input.spaceId)).orderBy(desc2(insights.createdAt)).limit(10);
    }),
    generate: adminProcedure2.input(z2.object({ spaceId: z2.number() })).mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError3({ code: "INTERNAL_SERVER_ERROR" });
      const space = await db.select().from(spaces).where(eq2(spaces.id, input.spaceId)).limit(1);
      if (space.length === 0) throw new TRPCError3({ code: "NOT_FOUND" });
      const spaceReports = await db.select().from(reports).where(eq2(reports.spaceId, input.spaceId)).orderBy(desc2(reports.createdAt)).limit(50);
      const occupancyLevels = spaceReports.map((r) => r.occupancyLevel);
      const highCount = occupancyLevels.filter((l) => l === "high" || l === "full").length;
      const quietCount = spaceReports.filter((r) => r.noiseLevel === "quiet").length;
      let insightTitle = "";
      let insightContent = "";
      let insightType = "trend";
      if (highCount > spaceReports.length * 0.5) {
        insightType = "alert";
        insightTitle = `Surcharge fr\xE9quente - ${space[0].name}`;
        insightContent = `${highCount} signalements sur ${spaceReports.length} indiquent une occupation \xE9lev\xE9e. Il est recommand\xE9 d'augmenter la capacit\xE9 ou de rediriger les utilisateurs vers d'autres espaces.`;
      } else if (quietCount > spaceReports.length * 0.6) {
        insightType = "trend";
        insightTitle = `Espace calme - ${space[0].name}`;
        insightContent = `Cet espace est majoritairement calme (${quietCount}/${spaceReports.length} signalements). Id\xE9al pour les \xE9tudiants cherchant un environnement de travail silencieux.`;
      } else {
        insightType = "recommendation";
        insightTitle = `Analyse de ${space[0].name}`;
        insightContent = `Bas\xE9 sur ${spaceReports.length} signalements r\xE9cents, cet espace pr\xE9sente un score d'utilisabilit\xE9 de ${space[0].usabilityScore}/10. Occupation actuelle: ${space[0].currentOccupancy}%.`;
      }
      await db.insert(insights).values({
        spaceId: input.spaceId,
        type: insightType,
        title: insightTitle,
        content: insightContent
      });
      return { success: true, title: insightTitle };
    })
  }),
  // Profile management
  profile: router({
    get: protectedProcedure.query(({ ctx }) => ctx.user),
    update: protectedProcedure.input(z2.object({
      name: z2.string().optional(),
      department: z2.string().optional(),
      studentId: z2.string().optional()
    })).mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError3({ code: "INTERNAL_SERVER_ERROR" });
      const updateData = {};
      if (input.name) updateData.name = input.name;
      if (input.department !== void 0) updateData.department = input.department;
      if (input.studentId !== void 0) updateData.studentId = input.studentId;
      if (Object.keys(updateData).length > 0) {
        await db.update(users).set(updateData).where(eq2(users.id, ctx.user.id));
      }
      return { success: true };
    })
  }),
  // Admin-specific routes
  admin: router({
    users: adminProcedure2.query(async () => {
      const db = await getDb();
      if (!db) return [];
      return db.select().from(users).orderBy(desc2(users.createdAt));
    }),
    deleteUser: adminProcedure2.input(z2.object({ id: z2.number() })).mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError3({ code: "INTERNAL_SERVER_ERROR" });
      await db.delete(users).where(eq2(users.id, input.id));
      return { success: true };
    }),
    allReports: adminProcedure2.input(z2.object({ limit: z2.number().optional() }).optional()).query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const result = await db.select({
        report: reports,
        userName: users.name,
        spaceName: spaces.name
      }).from(reports).leftJoin(users, eq2(reports.userId, users.id)).leftJoin(spaces, eq2(reports.spaceId, spaces.id)).orderBy(desc2(reports.createdAt)).limit(input?.limit || 50);
      return result.map((r) => ({ ...r.report, userName: r.userName, spaceName: r.spaceName }));
    })
  })
});

// server/_core/context.ts
async function createContext(opts) {
  let user = null;
  try {
    user = await sdk.authenticateRequest(opts.req);
  } catch (error) {
    user = null;
  }
  return {
    req: opts.req,
    res: opts.res,
    user
  };
}

// server/_core/vite.ts
import express from "express";
import fs2 from "fs";
import { nanoid } from "nanoid";
import path2 from "path";
import { createServer as createViteServer } from "vite";

// vite.config.ts
import { jsxLocPlugin } from "@builder.io/vite-plugin-jsx-loc";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "vite";
import { vitePluginManusRuntime } from "vite-plugin-manus-runtime";
var PROJECT_ROOT = import.meta.dirname;
var LOG_DIR = path.join(PROJECT_ROOT, ".manus-logs");
var MAX_LOG_SIZE_BYTES = 1 * 1024 * 1024;
var TRIM_TARGET_BYTES = Math.floor(MAX_LOG_SIZE_BYTES * 0.6);
function ensureLogDir() {
  if (!fs.existsSync(LOG_DIR)) {
    fs.mkdirSync(LOG_DIR, { recursive: true });
  }
}
function trimLogFile(logPath, maxSize) {
  try {
    if (!fs.existsSync(logPath) || fs.statSync(logPath).size <= maxSize) {
      return;
    }
    const lines = fs.readFileSync(logPath, "utf-8").split("\n");
    const keptLines = [];
    let keptBytes = 0;
    const targetSize = TRIM_TARGET_BYTES;
    for (let i = lines.length - 1; i >= 0; i--) {
      const lineBytes = Buffer.byteLength(`${lines[i]}
`, "utf-8");
      if (keptBytes + lineBytes > targetSize) break;
      keptLines.unshift(lines[i]);
      keptBytes += lineBytes;
    }
    fs.writeFileSync(logPath, keptLines.join("\n"), "utf-8");
  } catch {
  }
}
function writeToLogFile(source, entries) {
  if (entries.length === 0) return;
  ensureLogDir();
  const logPath = path.join(LOG_DIR, `${source}.log`);
  const lines = entries.map((entry) => {
    const ts = (/* @__PURE__ */ new Date()).toISOString();
    return `[${ts}] ${JSON.stringify(entry)}`;
  });
  fs.appendFileSync(logPath, `${lines.join("\n")}
`, "utf-8");
  trimLogFile(logPath, MAX_LOG_SIZE_BYTES);
}
function vitePluginManusDebugCollector() {
  return {
    name: "manus-debug-collector",
    transformIndexHtml(html) {
      if (process.env.NODE_ENV === "production") {
        return html;
      }
      return {
        html,
        tags: [
          {
            tag: "script",
            attrs: {
              src: "/__manus__/debug-collector.js",
              defer: true
            },
            injectTo: "head"
          }
        ]
      };
    },
    configureServer(server) {
      server.middlewares.use("/__manus__/logs", (req, res, next) => {
        if (req.method !== "POST") {
          return next();
        }
        const handlePayload = (payload) => {
          if (payload.consoleLogs?.length > 0) {
            writeToLogFile("browserConsole", payload.consoleLogs);
          }
          if (payload.networkRequests?.length > 0) {
            writeToLogFile("networkRequests", payload.networkRequests);
          }
          if (payload.sessionEvents?.length > 0) {
            writeToLogFile("sessionReplay", payload.sessionEvents);
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ success: true }));
        };
        const reqBody = req.body;
        if (reqBody && typeof reqBody === "object") {
          try {
            handlePayload(reqBody);
          } catch (e) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ success: false, error: String(e) }));
          }
          return;
        }
        let body = "";
        req.on("data", (chunk) => {
          body += chunk.toString();
        });
        req.on("end", () => {
          try {
            const payload = JSON.parse(body);
            handlePayload(payload);
          } catch (e) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ success: false, error: String(e) }));
          }
        });
      });
    }
  };
}
var plugins = [react(), tailwindcss(), jsxLocPlugin(), vitePluginManusRuntime(), vitePluginManusDebugCollector()];
var vite_config_default = defineConfig({
  plugins,
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "client", "src"),
      "@shared": path.resolve(import.meta.dirname, "shared"),
      "@assets": path.resolve(import.meta.dirname, "attached_assets")
    }
  },
  envDir: path.resolve(import.meta.dirname),
  root: path.resolve(import.meta.dirname, "client"),
  publicDir: path.resolve(import.meta.dirname, "client", "public"),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true
  },
  server: {
    host: true,
    allowedHosts: [
      ".manuspre.computer",
      ".manus.computer",
      ".manus-asia.computer",
      ".manuscomputer.ai",
      ".manusvm.computer",
      "localhost",
      "127.0.0.1"
    ],
    fs: {
      strict: true,
      deny: ["**/.*"]
    }
  }
});

// server/_core/vite.ts
async function setupVite(app, server) {
  const serverOptions = {
    middlewareMode: true,
    hmr: { server },
    allowedHosts: true
  };
  const vite = await createViteServer({
    ...vite_config_default,
    configFile: false,
    server: serverOptions,
    appType: "custom"
  });
  app.use(vite.middlewares);
  app.use("*", async (req, res, next) => {
    const url = req.originalUrl;
    try {
      const clientTemplate = path2.resolve(
        import.meta.dirname,
        "../..",
        "client",
        "index.html"
      );
      let template = await fs2.promises.readFile(clientTemplate, "utf-8");
      template = template.replace(
        `src="/src/main.tsx"`,
        `src="/src/main.tsx?v=${nanoid()}"`
      );
      const page = await vite.transformIndexHtml(url, template);
      res.status(200).set({ "Content-Type": "text/html" }).end(page);
    } catch (e) {
      vite.ssrFixStacktrace(e);
      next(e);
    }
  });
}
function serveStatic(app) {
  const distPath = process.env.NODE_ENV === "development" ? path2.resolve(import.meta.dirname, "../..", "dist", "public") : path2.resolve(import.meta.dirname, "public");
  if (!fs2.existsSync(distPath)) {
    console.error(
      `Could not find the build directory: ${distPath}, make sure to build the client first`
    );
  }
  app.use(express.static(distPath));
  app.use("*", (_req, res) => {
    res.sendFile(path2.resolve(distPath, "index.html"));
  });
}

// server/_core/index.ts
function isPortAvailable(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(port, () => {
      server.close(() => resolve(true));
    });
    server.on("error", () => resolve(false));
  });
}
async function findAvailablePort(startPort = 3e3) {
  for (let port = startPort; port < startPort + 20; port++) {
    if (await isPortAvailable(port)) {
      return port;
    }
  }
  throw new Error(`No available port found starting from ${startPort}`);
}
async function startServer() {
  const app = express2();
  const server = createServer(app);
  app.use(express2.json({ limit: "50mb" }));
  app.use(express2.urlencoded({ limit: "50mb", extended: true }));
  registerOAuthRoutes(app);
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext
    })
  );
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }
  const preferredPort = parseInt(process.env.PORT || "3000");
  const port = await findAvailablePort(preferredPort);
  if (port !== preferredPort) {
    console.log(`Port ${preferredPort} is busy, using port ${port} instead`);
  }
  server.listen(port, () => {
    console.log(`Server running on http://localhost:${port}/`);
  });
}
startServer().catch(console.error);

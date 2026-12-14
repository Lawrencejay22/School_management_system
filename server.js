const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { randomBytes, scryptSync, timingSafeEqual } = require("node:crypto");
const { URL } = require("node:url");
const QRCode = require("qrcode");

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const DATA_DIR = path.join(ROOT, "data");
const IS_PRODUCTION = process.env.NODE_ENV === "production";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || (IS_PRODUCTION ? "0.0.0.0" : "127.0.0.1");
const DB_PATH = process.env.SCHOOL_DB_PATH || path.join(DATA_DIR, "school.sqlite");
const SESSION_COOKIE = "school_session";
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 5;
const sessions = new Map();
const loginAttempts = new Map();
const signupAttempts = new Map();

if (IS_PRODUCTION && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ADMIN_EMAIL) || ADMIN_PASSWORD.length < 16)) {
  throw new Error("Production requires a valid ADMIN_EMAIL and an ADMIN_PASSWORD of at least 16 characters.");
}

function checkSignupLimit(ip) {
  const entry = signupAttempts.get(ip);
  if (!entry || Date.now() - entry.startedAt >= LOGIN_WINDOW_MS) {
    signupAttempts.set(ip, { startedAt: Date.now(), attempts: 1 });
    return true;
  }
  if (entry.attempts >= MAX_LOGIN_ATTEMPTS) return false;
  entry.attempts += 1;
  return true;
}

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec(fs.readFileSync(path.join(ROOT, "schema.sql"), "utf8"));
function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((entry) => entry.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}
ensureColumn("teachers", "department_id", "INTEGER REFERENCES departments(id) ON DELETE SET NULL");
ensureColumn("students", "program_id", "INTEGER REFERENCES programs(id) ON DELETE SET NULL");
ensureColumn("students", "year_level", "INTEGER CHECK (year_level IS NULL OR year_level BETWEEN 1 AND 8)");
ensureColumn("users", "borrow_suspended_until", "TEXT");
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_students_program_id ON students(program_id);
  CREATE INDEX IF NOT EXISTS idx_teachers_department_id ON teachers(department_id);
`);
db.exec("PRAGMA foreign_keys = ON");

function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  return {
    salt,
    hash: scryptSync(password, salt, 64).toString("hex"),
  };
}

if (IS_PRODUCTION) {
  const adminPassword = hashPassword(ADMIN_PASSWORD);
  db.prepare(`
    INSERT INTO users (email, password_salt, password_hash, role)
    VALUES (?, ?, ?, 'admin')
    ON CONFLICT(email) DO UPDATE SET
      password_salt = excluded.password_salt,
      password_hash = excluded.password_hash,
      role = 'admin',
      teacher_id = NULL,
      student_id = NULL,
      is_active = 1
  `).run(ADMIN_EMAIL, adminPassword.salt, adminPassword.hash);
  db.prepare("UPDATE users SET is_active = 0 WHERE role = 'admin' AND email != ?").run(ADMIN_EMAIL);
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    ...securityHeaders(),
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function securityHeaders() {
  return {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    ...(IS_PRODUCTION ? { "Strict-Transport-Security": "max-age=31536000; includeSubDomains" } : {}),
  };
}

function getSession(req) {
  const cookies = (req.headers.cookie || "").split(";");
  const value = cookies.map((cookie) => cookie.trim())
    .find((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`))
    ?.slice(SESSION_COOKIE.length + 1);
  if (!value) return null;

  const session = sessions.get(value);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(value);
    return null;
  }
  const account = db.prepare("SELECT is_active FROM users WHERE id = ?").get(session.user.id);
  if (!account || !account.is_active) {
    sessions.delete(value);
    return null;
  }
  return session;
}

function createSession(res, user) {
  const token = randomBytes(32).toString("base64url");
  const csrfToken = randomBytes(32).toString("base64url");
  const sessionUser = {
    id: user.id,
    email: user.email,
    role: user.role,
    teacher_id: user.teacher_id,
    student_id: user.student_id,
  };
  sessions.set(token, { csrfToken, expiresAt: Date.now() + SESSION_TTL_MS, user: sessionUser });
  const secure = IS_PRODUCTION ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_MS / 1000}${secure}`);
  return { csrfToken, user: sessionUser };
}

function clearSession(req, res) {
  const cookies = (req.headers.cookie || "").split(";");
  const value = cookies.map((cookie) => cookie.trim())
    .find((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`))
    ?.slice(SESSION_COOKIE.length + 1);
  if (value) sessions.delete(value);
  const secure = IS_PRODUCTION ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`);
}

function checkLoginLimit(ip) {
  const entry = loginAttempts.get(ip);
  if (!entry || Date.now() - entry.startedAt >= LOGIN_WINDOW_MS) {
    loginAttempts.set(ip, { startedAt: Date.now(), attempts: 0 });
    return true;
  }
  return entry.attempts < MAX_LOGIN_ATTEMPTS;
}

function recordLoginFailure(ip) {
  const entry = loginAttempts.get(ip);
  if (entry && Date.now() - entry.startedAt < LOGIN_WINDOW_MS) {
    entry.attempts += 1;
  } else {
    loginAttempts.set(ip, { startedAt: Date.now(), attempts: 1 });
  }
}

function authorizeApiRequest(req, res, url) {
  if (!IS_PRODUCTION) {
    req.authSession = { id: 0, email: "local@schooldesk", role: "admin", teacher_id: null, student_id: null };
    return true;
  }
  const { pathname } = url;
  if ((req.method === "GET" && (pathname === "/api/auth/status" || pathname === "/api/health")) ||
      (req.method === "POST" && (pathname === "/api/auth/login" || pathname === "/api/auth/signup"))) {
    return true;
  }

  const session = getSession(req);
  if (!session) {
    sendJson(res, 401, { error: "Please sign in to continue." });
    return false;
  }
  if (!["GET", "HEAD"].includes(req.method) && req.headers["x-csrf-token"] !== session.csrfToken) {
    sendJson(res, 403, { error: "The security token is missing or expired. Refresh the page and try again." });
    return false;
  }
  req.authSession = session.user;
  return true;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(new HttpError(413, "Request body is too large."));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!body) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new HttpError(400, "Request body must be valid JSON."));
      }
    });
    req.on("error", reject);
  });
}

function requiredText(value, label) {
  if (typeof value !== "string" || !value.trim()) {
    throw new HttpError(400, `${label} is required.`);
  }
  return value.trim();
}

function optionalText(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new HttpError(400, "Text fields must be strings.");
  return value.trim() || null;
}

function positiveNumber(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    throw new HttpError(400, `${label} must be a positive number.`);
  }
  return number;
}

function positiveMoney(value, label) {
  const number = positiveNumber(value, label);
  const rounded = Math.round(number * 100);
  if (rounded < 1 || Math.abs(number - rounded / 100) > 1e-8) {
    throw new HttpError(400, `${label} must be at least 0.01 and have no more than two decimal places.`);
  }
  return rounded / 100;
}

function validDate(value, label) {
  const date = requiredText(value, label);
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new HttpError(400, `${label} must be a valid date.`);
  }
  return date;
}

function validDateTime(value, label) {
  const dateTime = requiredText(value, label);
  const parsed = new Date(dateTime);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(dateTime) || Number.isNaN(parsed.getTime())) {
    throw new HttpError(400, `${label} must be a valid date and time.`);
  }
  return parsed.toISOString();
}

function enumValue(value, allowed, label) {
  if (!allowed.includes(value)) {
    throw new HttpError(400, `${label} must be one of: ${allowed.join(", ")}.`);
  }
  return value;
}

function getId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(400, "A valid record ID is required.");
  return id;
}

function ensureExists(table, id) {
  const record = db.prepare(`SELECT id FROM ${table} WHERE id = ?`).get(id);
  if (!record) throw new HttpError(404, "Record not found.");
}

function emailAddress(value) {
  const email = requiredText(value, "Email").toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, "Enter a valid email address.");
  }
  return email;
}

function requireRoles(req, res, allowedRoles) {
  if (allowedRoles.includes(req.authSession?.role)) return true;
  sendJson(res, 403, { error: "You do not have permission to access this resource." });
  return false;
}

function getAccessibleSection(req, sectionId) {
  const section = db.prepare("SELECT id, teacher_id FROM academic_sections WHERE id = ?").get(sectionId);
  if (!section) throw new HttpError(404, "Section not found.");
  if (req.authSession.role === "teacher" && section.teacher_id !== req.authSession.teacher_id) {
    throw new HttpError(403, "You can only manage sections assigned to you.");
  }
  return section;
}

function findSignupProfile(signup) {
  if (signup.role === "student") {
    return db.prepare(`
      SELECT id FROM students
      WHERE admission_no = ? AND lower(trim(email)) = ?
        AND lower(trim(first_name)) = lower(?) AND lower(trim(last_name)) = lower(?)
    `).get(signup.admission_no, signup.email, signup.first_name, signup.last_name);
  }
  return db.prepare(`
    SELECT id FROM teachers
    WHERE lower(trim(email)) = ?
      AND lower(trim(first_name)) = lower(?) AND lower(trim(last_name)) = lower(?)
  `).get(signup.email, signup.first_name, signup.last_name);
}

function activateSignup(signup, reviewedBy = null) {
  const profile = findSignupProfile(signup);
  if (!profile) return null;
  const linkedUser = signup.role === "student"
    ? db.prepare("SELECT id FROM users WHERE student_id = ?").get(profile.id)
    : db.prepare("SELECT id FROM users WHERE teacher_id = ?").get(profile.id);
  if (linkedUser) throw new HttpError(409, "This college profile already has a login account.");
  if (db.prepare("SELECT id FROM users WHERE lower(email) = ?").get(signup.email)) {
    throw new HttpError(409, "An account with this email already exists.");
  }

  db.exec("BEGIN");
  try {
    const result = signup.role === "student"
      ? db.prepare(`
        INSERT INTO users (email, password_salt, password_hash, role, student_id)
        VALUES (?, ?, ?, 'student', ?)
      `).run(signup.email, signup.password_salt, signup.password_hash, profile.id)
      : db.prepare(`
        INSERT INTO users (email, password_salt, password_hash, role, teacher_id)
        VALUES (?, ?, ?, 'teacher', ?)
      `).run(signup.email, signup.password_salt, signup.password_hash, profile.id);
    if (signup.id) {
      const update = db.prepare(`
        UPDATE signup_requests SET status = 'Approved', reviewed_at = datetime('now'),
          reviewed_by = ?, linked_user_id = ? WHERE id = ? AND status = 'Pending'
      `).run(reviewedBy, Number(result.lastInsertRowid), signup.id);
      if (update.changes !== 1) throw new HttpError(409, "This signup request is no longer pending.");
    }
    const user = db.prepare(`
      SELECT id, email, role, teacher_id, student_id, is_active FROM users WHERE id = ?
    `).get(Number(result.lastInsertRowid));
    db.exec("COMMIT");
    return user;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function handleApi(req, res, url) {
  const { pathname, searchParams } = url;

  if (req.method === "GET" && pathname === "/api/auth/status") {
    const session = IS_PRODUCTION ? getSession(req) : null;
    sendJson(res, 200, {
      enabled: IS_PRODUCTION,
      authenticated: !IS_PRODUCTION || Boolean(session),
      user: session?.user || (IS_PRODUCTION ? null : req.authSession),
      ...(session ? { csrfToken: session.csrfToken } : {}),
    });
    return;
  }

  if (req.method === "POST" && pathname === "/api/auth/login") {
    if (!IS_PRODUCTION) {
      sendJson(res, 400, { error: "Authentication is only enabled in production." });
      return;
    }
    const ip = req.socket.remoteAddress || "unknown";
    if (!checkLoginLimit(ip)) {
      sendJson(res, 429, { error: "Too many sign-in attempts. Try again in 15 minutes." });
      return;
    }
    return readBody(req).then((body) => {
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const role = ["admin", "teacher", "student"].includes(body.role) ? body.role : "";
      let user = email && role
        ? db.prepare(`
          SELECT id, email, password_salt, password_hash, role, teacher_id, student_id, is_active
          FROM users WHERE email = ? AND role = ?
        `).get(email, role)
        : null;
      const pendingSignup = !user && email && ["teacher", "student"].includes(role)
        ? db.prepare(`
          SELECT id, email, password_salt, password_hash, role, first_name, last_name, admission_no
          FROM signup_requests WHERE email = ? AND role = ? AND status = 'Pending'
          ORDER BY requested_at DESC, id DESC LIMIT 1
        `).get(email, role)
        : null;
      const credentials = user || pendingSignup;
      const password = typeof body.password === "string" ? body.password : "";
      const salt = credentials ? credentials.password_salt : randomBytes(16).toString("hex");
      const expectedHash = credentials ? Buffer.from(credentials.password_hash, "hex") : Buffer.alloc(64);
      const candidate = password.length <= 1024 ? scryptSync(password, salt, 64) : Buffer.alloc(64);
      if (!timingSafeEqual(candidate, expectedHash) || !credentials || (user && !user.is_active)) {
        recordLoginFailure(ip);
        sendJson(res, 401, { error: "Invalid email, role, or password." });
        return;
      }
      if (pendingSignup) {
        user = activateSignup(pendingSignup);
        if (!user) {
          recordLoginFailure(ip);
          sendJson(res, 403, {
            error: "Your signup does not yet match an existing college profile. Contact the college office to verify your details.",
          });
          return;
        }
      }
      loginAttempts.delete(ip);
      const session = createSession(res, user);
      sendJson(res, 200, { ok: true, ...session });
    });
  }

  if (req.method === "POST" && pathname === "/api/auth/signup") {
    if (!IS_PRODUCTION) {
      sendJson(res, 400, { error: "Public signup is only enabled in production." });
      return;
    }
    const ip = req.socket.remoteAddress || "unknown";
    if (!checkSignupLimit(ip)) {
      sendJson(res, 429, { error: "Too many signup attempts. Try again in 15 minutes." });
      return;
    }
    return readBody(req).then((body) => {
      const role = enumValue(body.role, ["teacher", "student"], "Account type");
      const email = emailAddress(body.email);
      const firstName = requiredText(body.first_name, "First name");
      const lastName = requiredText(body.last_name, "Last name");
      const admissionNo = role === "student" ? requiredText(body.admission_no, "Student ID") : null;
      const password = typeof body.password === "string" ? body.password : "";
      if (firstName.length > 80 || lastName.length > 80 || (admissionNo && admissionNo.length > 64)) {
        throw new HttpError(400, "Names or student ID exceed the allowed length.");
      }
      if (password.length < 12 || password.length > 1024) {
        throw new HttpError(400, "Passwords must be between 12 and 1024 characters.");
      }
      if (db.prepare("SELECT id FROM users WHERE lower(email) = ?").get(email)) {
        throw new HttpError(409, "An account with this email already exists.");
      }
      if (db.prepare("SELECT id FROM signup_requests WHERE lower(email) = ? AND status = 'Pending'").get(email)) {
        throw new HttpError(409, "A signup request for this email is already pending. Try signing in; matching profiles can activate automatically.");
      }
      const credentials = hashPassword(password);
      const inserted = db.prepare(`
        INSERT INTO signup_requests
          (email, password_salt, password_hash, role, first_name, last_name, admission_no)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(email, credentials.salt, credentials.hash, role, firstName, lastName, admissionNo);
      const signup = {
        id: Number(inserted.lastInsertRowid),
        email,
        password_salt: credentials.salt,
        password_hash: credentials.hash,
        role,
        first_name: firstName,
        last_name: lastName,
        admission_no: admissionNo,
      };
      let user;
      try {
        user = activateSignup(signup);
      } catch (error) {
        db.prepare("DELETE FROM signup_requests WHERE id = ? AND status = 'Pending'").run(signup.id);
        throw error;
      }
      if (user) {
        const session = createSession(res, user);
        sendJson(res, 201, { ok: true, message: "Account created. You are now signed in.", ...session });
        return;
      }
      sendJson(res, 202, {
        ok: true,
        message: "Signup received. We couldn't match your details to an existing college profile, so an administrator must review it before you can sign in.",
      });
    });
  }

  if (req.method === "POST" && pathname === "/api/auth/logout") {
    clearSession(req, res);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "GET" && pathname === "/api/health") {
    sendJson(res, 200, { status: "ok" });
    return;
  }

  const sectionAttendancePath = /^\/api\/sections\/\d+\/attendance$/.test(pathname);
  const sectionStudentsPath = /^\/api\/sections\/\d+\/students$/.test(pathname);
  if ((sectionAttendancePath || sectionStudentsPath) && !requireRoles(req, res, ["admin", "teacher"])) return;
  if (pathname === "/api/sections" && req.method === "GET") {
    if (!requireRoles(req, res, ["admin", "teacher"])) return;
  } else if (pathname.startsWith("/api/portal/")) {
    const allowed = pathname === "/api/portal/sections" || pathname === "/api/portal/profile"
      ? ["student", "teacher"]
      : pathname === "/api/portal/summary"
        ? ["student", "teacher", "admin"]
        : pathname === "/api/portal/attendance" || pathname === "/api/portal/fees"
          ? ["student"]
          : [];
    if (!requireRoles(req, res, allowed)) return;
  } else if (pathname.startsWith("/api/signup-requests")) {
    if (!requireRoles(req, res, ["admin"])) return;
  } else if (pathname.startsWith("/api/events")) {
    const allowed = req.method === "GET" ? ["admin", "teacher", "student"] : ["admin"];
    if (!requireRoles(req, res, allowed)) return;
  } else if (pathname.startsWith("/api/equipment")) {
    const isItemList = pathname === "/api/equipment/items" && req.method === "GET";
    const isLoanList = pathname === "/api/equipment/loans" && req.method === "GET";
    const isStudentRequest = pathname === "/api/equipment/requests" && req.method === "POST";
    const isOfficerRoute = (pathname === "/api/equipment/requests" && req.method === "GET") ||
      (/^\/api\/equipment\/requests\/\d+\/(approve|reject)$/.test(pathname) && req.method === "POST") ||
      (/^\/api\/equipment\/items\/by-tag\/[^/]+$/.test(pathname) && req.method === "GET") ||
      (/^\/api\/equipment\/items\/\d+\/qr$/.test(pathname) && req.method === "GET") ||
      (/^\/api\/equipment\/items\/\d+\/(checkout|return)$/.test(pathname) && req.method === "POST");
    if (isItemList || isLoanList) {
      if (!requireRoles(req, res, ["admin", "teacher", "student"])) return;
    } else if (isStudentRequest) {
      if (!requireRoles(req, res, ["student"])) return;
    } else if (isOfficerRoute) {
      if (!requireRoles(req, res, ["admin", "teacher"])) return;
    } else if (!requireRoles(req, res, ["admin"])) return;
  } else if (
    pathname.startsWith("/api/students") ||
    pathname.startsWith("/api/teachers") ||
    pathname.startsWith("/api/classes") ||
    pathname.startsWith("/api/attendance") ||
    pathname.startsWith("/api/fees") ||
    pathname.startsWith("/api/departments") ||
    pathname.startsWith("/api/programs") ||
    pathname.startsWith("/api/courses") ||
    pathname.startsWith("/api/enrollments") ||
    pathname.startsWith("/api/accounts") ||
    (pathname.startsWith("/api/sections") && !sectionAttendancePath && !sectionStudentsPath)
  ) {
    if (!requireRoles(req, res, ["admin"])) return;
  }

  if (req.method === "GET" && (pathname === "/api/dashboard" || pathname === "/api/portal/summary")) {
    const today = new Date().toISOString().slice(0, 10);
    const user = req.authSession;
    if (user.role === "student") {
      const student = db.prepare(`
        SELECT s.id, s.admission_no, s.first_name, s.last_name, s.year_level,
          p.name AS program_name
        FROM students s LEFT JOIN programs p ON p.id = s.program_id WHERE s.id = ?
      `).get(user.student_id);
      const counts = db.prepare(`
        SELECT
          (SELECT COUNT(*) FROM enrollments WHERE student_id = ? AND status = 'Enrolled') AS sections,
          (SELECT COUNT(DISTINCT e.student_id) FROM section_attendance sa JOIN enrollments e ON e.id = sa.enrollment_id
            WHERE e.student_id = ? AND sa.attendance_date = ? AND sa.status = 'Present') AS present_today,
          (SELECT COALESCE(SUM(amount_due - amount_paid), 0) FROM fee_invoices WHERE student_id = ?) AS outstanding_fees
      `).get(user.student_id, user.student_id, today, user.student_id);
      sendJson(res, 200, { role: user.role, student, today, ...counts });
      return;
    }

    if (req.method === "GET" && pathname === "/api/portal/summary") {
      const user = req.authSession;
      if (user.role === "teacher") {
        const teacher = db.prepare("SELECT first_name, last_name FROM teachers WHERE id = ?").get(user.teacher_id);
        const counts = db.prepare(`
          SELECT
            (SELECT COUNT(*) FROM academic_sections WHERE teacher_id = ?) AS sections,
            (SELECT COUNT(DISTINCT e.student_id) FROM enrollments e
              JOIN academic_sections s ON s.id = e.section_id
              WHERE s.teacher_id = ? AND e.status = 'Enrolled') AS students,
            (SELECT COUNT(DISTINCT e.student_id) FROM section_attendance a
              JOIN enrollments e ON e.id = a.enrollment_id
              JOIN academic_sections s ON s.id = e.section_id
              WHERE s.teacher_id = ? AND a.attendance_date = ? AND a.status = 'Present') AS present_today
        `).get(user.teacher_id, user.teacher_id, user.teacher_id, new Date().toISOString().slice(0, 10));
        sendJson(res, 200, { role: user.role, teacher, ...counts });
        return;
      }

      if (user.role === "student") {
        const student = db.prepare(`
          SELECT s.id, s.admission_no, s.first_name, s.last_name, s.year_level,
            p.name AS program_name
          FROM students s LEFT JOIN programs p ON p.id = s.program_id WHERE s.id = ?
        `).get(user.student_id);
        if (!student) throw new HttpError(404, "Linked student profile not found.");
        const counts = db.prepare(`
          SELECT
            (SELECT COUNT(*) FROM enrollments WHERE student_id = ? AND status = 'Enrolled') AS sections,
            (SELECT COUNT(DISTINCT e.student_id) FROM section_attendance a
              JOIN enrollments e ON e.id = a.enrollment_id
              WHERE e.student_id = ? AND a.attendance_date = ? AND a.status = 'Present') AS present_today,
            (SELECT COALESCE(SUM(amount_due - amount_paid), 0) FROM fee_invoices WHERE student_id = ?) AS outstanding_fees
        `).get(user.student_id, user.student_id, new Date().toISOString().slice(0, 10), user.student_id);
        sendJson(res, 200, { role: user.role, student, ...counts });
        return;
      }

      const counts = db.prepare(`
        SELECT
          (SELECT COUNT(*) FROM students WHERE status = 'Active') AS students,
          (SELECT COUNT(*) FROM teachers) AS teachers,
          (SELECT COUNT(*) FROM programs) AS programs,
          (SELECT COUNT(*) FROM courses) AS courses,
          (SELECT COUNT(*) FROM academic_sections) AS sections,
          (SELECT COALESCE(SUM(amount_due - amount_paid), 0) FROM fee_invoices) AS outstanding_fees
      `).get();
      sendJson(res, 200, { role: user.role, ...counts });
      return;
    }

    if (user.role === "teacher") {
      const counts = db.prepare(`
        SELECT
          (SELECT COUNT(*) FROM academic_sections WHERE teacher_id = ?) AS sections,
          (SELECT COUNT(DISTINCT e.student_id) FROM enrollments e JOIN academic_sections s ON s.id = e.section_id
            WHERE s.teacher_id = ? AND e.status = 'Enrolled') AS students,
          (SELECT COUNT(DISTINCT s.course_id) FROM academic_sections s WHERE s.teacher_id = ?) AS courses,
          (SELECT COUNT(DISTINCT e.student_id) FROM section_attendance a
            JOIN enrollments e ON e.id = a.enrollment_id
            JOIN academic_sections s ON s.id = e.section_id
            WHERE s.teacher_id = ? AND a.attendance_date = ? AND a.status = 'Present') AS present_today
      `).get(user.teacher_id, user.teacher_id, user.teacher_id, user.teacher_id, today);
      sendJson(res, 200, { role: user.role, today, ...counts });
      return;
    }

    const counts = db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM students WHERE status = 'Active') AS students,
        (SELECT COUNT(*) FROM teachers) AS teachers,
        (SELECT COUNT(*) FROM programs) AS programs,
        (SELECT COUNT(*) FROM courses) AS courses,
        (SELECT COUNT(*) FROM academic_sections) AS sections,
        (SELECT COALESCE(SUM(amount_due - amount_paid), 0) FROM fee_invoices) AS outstanding_fees,
        (SELECT COUNT(DISTINCT e.student_id) FROM section_attendance a
          JOIN enrollments e ON e.id = a.enrollment_id
          WHERE a.attendance_date = ? AND a.status = 'Present') AS present_today
    `).get(today);
    const recentStudents = db.prepare(`
      SELECT s.id, s.admission_no, s.first_name, s.last_name, s.status, s.year_level,
        p.name AS program_name
      FROM students s LEFT JOIN programs p ON p.id = s.program_id
      ORDER BY s.created_at DESC, s.id DESC LIMIT 6
    `).all();
    sendJson(res, 200, { role: user.role, ...counts, today, recent_students: recentStudents });
    return;
  }

  if (req.method === "GET" && pathname === "/api/portal/profile") {
    const user = req.authSession;
    const profile = user.role === "student"
      ? db.prepare(`
        SELECT s.id, s.admission_no, s.first_name, s.last_name, s.gender, s.date_of_birth,
          s.email, s.status, s.year_level, p.name AS program_name, p.code AS program_code,
          d.name AS department_name
        FROM students s LEFT JOIN programs p ON p.id = s.program_id
        LEFT JOIN departments d ON d.id = p.department_id WHERE s.id = ?
      `).get(user.student_id)
      : db.prepare(`
        SELECT t.id, t.first_name, t.last_name, t.subject, t.email, t.phone,
          d.name AS department_name
        FROM teachers t LEFT JOIN departments d ON d.id = t.department_id WHERE t.id = ?
      `).get(user.teacher_id);
    if (!profile) throw new HttpError(404, "Linked profile not found.");
    sendJson(res, 200, { role: user.role, ...profile });
    return;
  }

  if (req.method === "GET" && pathname === "/api/portal/sections") {
    const user = req.authSession;
    const where = user.role === "student"
      ? "WHERE EXISTS (SELECT 1 FROM enrollments e WHERE e.section_id = s.id AND e.student_id = ? AND e.status = 'Enrolled')"
      : "WHERE s.teacher_id = ?";
    const id = user.role === "student" ? user.student_id : user.teacher_id;
    const sections = db.prepare(`
      SELECT s.id, s.section_code, s.academic_year, s.semester, s.room, s.schedule,
        c.code AS course_code, c.title AS course_title, c.units,
        t.first_name AS teacher_first_name, t.last_name AS teacher_last_name,
        (SELECT COUNT(*) FROM enrollments x WHERE x.section_id = s.id AND x.status = 'Enrolled') AS student_count
      FROM academic_sections s JOIN courses c ON c.id = s.course_id
      LEFT JOIN teachers t ON t.id = s.teacher_id
      ${where}
      ORDER BY s.academic_year DESC, s.semester, c.code, s.section_code
    `).all(id);
    sendJson(res, 200, sections);
    return;
  }

  if (req.method === "GET" && pathname === "/api/portal/attendance") {
    const records = db.prepare(`
      SELECT a.attendance_date, a.status, c.code AS course_code, c.title AS course_title,
        s.section_code, s.semester
      FROM section_attendance a
      JOIN enrollments e ON e.id = a.enrollment_id
      JOIN academic_sections s ON s.id = e.section_id
      JOIN courses c ON c.id = s.course_id
      WHERE e.student_id = ?
      ORDER BY a.attendance_date DESC LIMIT 100
    `).all(req.authSession.student_id);
    sendJson(res, 200, records);
    return;
  }

  if (req.method === "GET" && pathname === "/api/portal/fees") {
    const fees = db.prepare(`
      SELECT f.*, ROUND(f.amount_due - f.amount_paid, 2) AS balance,
        CASE WHEN f.amount_paid >= f.amount_due THEN 'Paid'
          WHEN f.amount_paid > 0 THEN 'Partial' ELSE 'Unpaid' END AS status
      FROM fee_invoices f WHERE f.student_id = ?
      ORDER BY f.due_date DESC
    `).all(req.authSession.student_id);
    sendJson(res, 200, fees);
    return;
  }

  if (req.method === "GET" && pathname === "/api/events") {
    sendJson(res, 200, db.prepare(`
      SELECT id, title, description, location, starts_at, ends_at
      FROM school_events
      ORDER BY starts_at, id
    `).all());
    return;
  }
  if (req.method === "POST" && pathname === "/api/events") {
    return readBody(req).then((body) => {
      const startsAt = validDateTime(body.starts_at, "Event start");
      const endsAt = validDateTime(body.ends_at, "Event end");
      if (endsAt <= startsAt) throw new HttpError(400, "Event end must be after its start.");
      const result = db.prepare(`
        INSERT INTO school_events (title, description, location, starts_at, ends_at, created_by)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        requiredText(body.title, "Event title"),
        optionalText(body.description),
        optionalText(body.location),
        startsAt,
        endsAt,
        req.authSession.id || null,
      );
      sendJson(res, 201, { id: Number(result.lastInsertRowid) });
    });
  }
  const eventMatch = pathname.match(/^\/api\/events\/(\d+)$/);
  if (eventMatch && req.method === "PUT") {
    return readBody(req).then((body) => {
      const id = getId(eventMatch[1]);
      ensureExists("school_events", id);
      const startsAt = validDateTime(body.starts_at, "Event start");
      const endsAt = validDateTime(body.ends_at, "Event end");
      if (endsAt <= startsAt) throw new HttpError(400, "Event end must be after its start.");
      db.prepare(`
        UPDATE school_events SET title = ?, description = ?, location = ?, starts_at = ?, ends_at = ?
        WHERE id = ?
      `).run(
        requiredText(body.title, "Event title"),
        optionalText(body.description),
        optionalText(body.location),
        startsAt,
        endsAt,
        id,
      );
      sendJson(res, 200, { id });
    });
  }
  if (eventMatch && req.method === "DELETE") {
    const id = getId(eventMatch[1]);
    ensureExists("school_events", id);
    db.prepare("DELETE FROM school_events WHERE id = ?").run(id);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "GET" && pathname === "/api/equipment/items") {
    const officer = ["admin", "teacher"].includes(req.authSession.role);
    const items = db.prepare(`
      SELECT i.id, i.name, i.tag_code, i.category, i.description, i.is_active,
        CASE WHEN l.id IS NULL THEN 'Available' ELSE 'In Use' END AS availability,
        l.id AS active_loan_id, l.status AS loan_status, l.due_at, l.late_flag,
        CASE WHEN l.status = 'Checked out' AND l.due_at < ? THEN 1 ELSE 0 END AS overdue,
        s.first_name AS borrower_first_name, s.last_name AS borrower_last_name,
        s.email AS borrower_email
      FROM equipment_items i
      LEFT JOIN equipment_loans l ON l.item_id = i.id AND l.status IN ('Approved', 'Checked out')
      LEFT JOIN students s ON s.id = l.student_id
      ${officer ? "" : "WHERE i.is_active = 1"}
      ORDER BY i.name, i.id
    `).all(new Date().toISOString());
    sendJson(res, 200, officer ? items : items.map((item) => ({
      id: item.id,
      name: item.name,
      category: item.category,
      description: item.description,
      availability: item.availability,
    })));
    return;
  }

  if (req.method === "GET" && pathname === "/api/equipment/loans") {
    const student = req.authSession.role === "student";
    const loans = db.prepare(`
      SELECT l.id, l.item_id, l.student_id, l.status, l.requested_at, l.approved_at,
        l.checked_out_at, l.due_at, l.returned_at, l.late_flag, i.name AS item_name,
        i.tag_code, s.first_name AS borrower_first_name, s.last_name AS borrower_last_name,
        s.admission_no, s.email AS borrower_email,
        CASE WHEN l.status = 'Checked out' AND l.due_at < ? THEN 'Overdue'
          WHEN l.status = 'Returned' AND l.late_flag = 1 THEN 'Late flag'
          ELSE l.status END AS display_status
      FROM equipment_loans l JOIN equipment_items i ON i.id = l.item_id
      JOIN students s ON s.id = l.student_id
      ${student ? "WHERE l.student_id = ?" : ""}
      ORDER BY l.requested_at DESC, l.id DESC
    `).all(...(student ? [new Date().toISOString(), req.authSession.student_id] : [new Date().toISOString()]));
    const user = student
      ? db.prepare("SELECT borrow_suspended_until FROM users WHERE id = ?").get(req.authSession.id)
      : null;
    sendJson(res, 200, { loans, borrow_suspended_until: user?.borrow_suspended_until || null });
    return;
  }

  if (req.method === "GET" && pathname === "/api/equipment/requests") {
    const requests = db.prepare(`
      SELECT l.id, l.requested_at, i.name AS item_name, i.tag_code,
        s.id AS student_id, s.first_name, s.last_name, s.admission_no, s.email
      FROM equipment_loans l JOIN equipment_items i ON i.id = l.item_id
      JOIN students s ON s.id = l.student_id
      WHERE l.status = 'Requested'
      ORDER BY l.requested_at, l.id
    `).all();
    sendJson(res, 200, requests);
    return;
  }

  if (req.method === "POST" && pathname === "/api/equipment/requests") {
    return readBody(req).then((body) => {
      const studentId = req.authSession.student_id;
      if (!studentId) throw new HttpError(403, "A verified student profile is required to borrow equipment.");
      const student = db.prepare("SELECT status FROM students WHERE id = ?").get(studentId);
      if (!student || student.status !== "Active") throw new HttpError(403, "Only active students may request equipment.");
      const account = db.prepare("SELECT borrow_suspended_until FROM users WHERE id = ?").get(req.authSession.id);
      const now = new Date();
      if (account?.borrow_suspended_until && new Date(account.borrow_suspended_until) > now) {
        throw new HttpError(403, `Borrowing is suspended until ${account.borrow_suspended_until}.`);
      }
      const activeLoans = db.prepare(`
        SELECT COUNT(*) AS count FROM equipment_loans
        WHERE student_id = ? AND status IN ('Approved', 'Checked out')
      `).get(studentId).count;
      if (activeLoans >= 2) throw new HttpError(409, "You may have at most two equipment items at a time.");
      const itemId = getId(body.item_id);
      const item = db.prepare("SELECT id, is_active FROM equipment_items WHERE id = ?").get(itemId);
      if (!item || !item.is_active) throw new HttpError(404, "Equipment item not found.");
      const activeItemLoan = db.prepare(`
        SELECT id FROM equipment_loans WHERE item_id = ? AND status IN ('Approved', 'Checked out')
      `).get(itemId);
      if (activeItemLoan) throw new HttpError(409, "This item is not available.");
      const result = db.prepare(`
        INSERT INTO equipment_loans (item_id, student_id) VALUES (?, ?)
      `).run(itemId, studentId);
      sendJson(res, 201, { id: Number(result.lastInsertRowid), status: "Requested" });
    });
  }

  const equipmentRequestMatch = pathname.match(/^\/api\/equipment\/requests\/(\d+)\/(approve|reject)$/);
  if (equipmentRequestMatch && req.method === "POST") {
    const requestId = getId(equipmentRequestMatch[1]);
    const action = equipmentRequestMatch[2];
    const request = db.prepare(`
      SELECT l.id, l.item_id, l.student_id, l.status, i.is_active
      FROM equipment_loans l JOIN equipment_items i ON i.id = l.item_id
      WHERE l.id = ?
    `).get(requestId);
    if (!request || request.status !== "Requested") throw new HttpError(404, "Pending equipment request not found.");
    if (action === "reject") {
      db.prepare("UPDATE equipment_loans SET status = 'Rejected' WHERE id = ?").run(requestId);
      sendJson(res, 200, { ok: true });
      return;
    }

    db.exec("BEGIN");
    try {
      if (!request.is_active) throw new HttpError(409, "This equipment item is inactive.");
      const student = db.prepare("SELECT status FROM students WHERE id = ?").get(request.student_id);
      if (!student || student.status !== "Active") throw new HttpError(409, "Only active students may borrow equipment.");
      const account = db.prepare("SELECT borrow_suspended_until FROM users WHERE student_id = ?").get(request.student_id);
      if (account?.borrow_suspended_until && new Date(account.borrow_suspended_until) > new Date()) {
        throw new HttpError(409, "This student has an active borrowing suspension.");
      }
      const activeLoans = db.prepare(`
        SELECT COUNT(*) AS count FROM equipment_loans
        WHERE student_id = ? AND status IN ('Approved', 'Checked out')
      `).get(request.student_id).count;
      if (activeLoans >= 2) throw new HttpError(409, "This student already has two active equipment items.");
      const activeItemLoan = db.prepare(`
        SELECT id FROM equipment_loans WHERE item_id = ? AND status IN ('Approved', 'Checked out')
      `).get(request.item_id);
      if (activeItemLoan) throw new HttpError(409, "This item has already been approved for another borrower.");
      db.prepare(`
        UPDATE equipment_loans SET status = 'Approved', approved_at = ?, approved_by = ?
        WHERE id = ? AND status = 'Requested'
      `).run(new Date().toISOString(), req.authSession.id || null, requestId);
      db.exec("COMMIT");
      sendJson(res, 200, { ok: true });
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return;
  }

  const itemByTagMatch = pathname.match(/^\/api\/equipment\/items\/by-tag\/([^/]+)$/);
  if (itemByTagMatch && req.method === "GET") {
    const tagCode = decodeURIComponent(itemByTagMatch[1]);
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(tagCode)) throw new HttpError(400, "Invalid equipment tag.");
    const item = db.prepare(`
      SELECT i.id, i.name, i.tag_code, i.category, i.description, i.is_active,
        l.id AS loan_id, l.student_id, l.status AS loan_status, l.due_at, l.late_flag,
        CASE WHEN l.status = 'Checked out' AND l.due_at < ? THEN 1 ELSE 0 END AS overdue,
        s.first_name AS borrower_first_name, s.last_name AS borrower_last_name,
        s.admission_no, s.email AS borrower_email
      FROM equipment_items i
      LEFT JOIN equipment_loans l ON l.item_id = i.id AND l.status IN ('Approved', 'Checked out')
      LEFT JOIN students s ON s.id = l.student_id
      WHERE i.tag_code = ?
    `).get(new Date().toISOString(), tagCode);
    if (!item) throw new HttpError(404, "Equipment item not found.");
    sendJson(res, 200, { ...item });
    return;
  }

  const itemQrMatch = pathname.match(/^\/api\/equipment\/items\/(\d+)\/qr$/);
  if (itemQrMatch && req.method === "GET") {
    const id = getId(itemQrMatch[1]);
    const item = db.prepare("SELECT tag_code FROM equipment_items WHERE id = ?").get(id);
    if (!item) throw new HttpError(404, "Equipment item not found.");
    return QRCode.toDataURL(`SCHOOL-EQUIPMENT:${item.tag_code}`, {
      errorCorrectionLevel: "M",
      margin: 2,
      width: 320,
    }).then((dataUrl) => sendJson(res, 200, { dataUrl, tag_code: item.tag_code }));
  }

  if (req.method === "POST" && pathname === "/api/equipment/items") {
    return readBody(req).then((body) => {
      const tagCode = requiredText(body.tag_code, "Equipment tag").toUpperCase();
      if (!/^[A-Z0-9._-]{1,64}$/.test(tagCode)) throw new HttpError(400, "Equipment tags may contain letters, numbers, dots, dashes, and underscores.");
      const result = db.prepare(`
        INSERT INTO equipment_items (name, tag_code, category, description)
        VALUES (?, ?, ?, ?)
      `).run(
        requiredText(body.name, "Item name"),
        tagCode,
        optionalText(body.category),
        optionalText(body.description),
      );
      sendJson(res, 201, { id: Number(result.lastInsertRowid) });
    });
  }
  const itemMatch = pathname.match(/^\/api\/equipment\/items\/(\d+)$/);
  if (itemMatch && req.method === "PUT") {
    return readBody(req).then((body) => {
      const id = getId(itemMatch[1]);
      ensureExists("equipment_items", id);
      const tagCode = requiredText(body.tag_code, "Equipment tag").toUpperCase();
      if (!/^[A-Z0-9._-]{1,64}$/.test(tagCode)) throw new HttpError(400, "Equipment tags may contain letters, numbers, dots, dashes, and underscores.");
      db.prepare(`
        UPDATE equipment_items SET name = ?, tag_code = ?, category = ?, description = ?
        WHERE id = ?
      `).run(
        requiredText(body.name, "Item name"),
        tagCode,
        optionalText(body.category),
        optionalText(body.description),
        id,
      );
      sendJson(res, 200, { id });
    });
  }
  const itemStatusMatch = pathname.match(/^\/api\/equipment\/items\/(\d+)\/status$/);
  if (itemStatusMatch && req.method === "POST") {
    return readBody(req).then((body) => {
      const id = getId(itemStatusMatch[1]);
      ensureExists("equipment_items", id);
      if (typeof body.is_active !== "boolean") throw new HttpError(400, "Item active status must be true or false.");
      if (!body.is_active && db.prepare(`
        SELECT id FROM equipment_loans WHERE item_id = ? AND status IN ('Approved', 'Checked out')
      `).get(id)) throw new HttpError(409, "Return or cancel this item's active loan before deactivating it.");
      db.prepare("UPDATE equipment_items SET is_active = ? WHERE id = ?").run(body.is_active ? 1 : 0, id);
      sendJson(res, 200, { id });
    });
  }

  const itemCheckoutMatch = pathname.match(/^\/api\/equipment\/items\/(\d+)\/checkout$/);
  if (itemCheckoutMatch && req.method === "POST") {
    return readBody(req).then((body) => {
      const itemId = getId(itemCheckoutMatch[1]);
      const loanId = getId(body.loan_id);
      if (body.school_id_verified !== true) throw new HttpError(400, "Verify the borrower's valid school ID before releasing equipment.");
      const loan = db.prepare(`
        SELECT id, student_id, status FROM equipment_loans WHERE id = ? AND item_id = ?
      `).get(loanId, itemId);
      if (!loan || loan.status !== "Approved") throw new HttpError(409, "This item has no approved pickup for that loan.");
      const student = db.prepare("SELECT status FROM students WHERE id = ?").get(loan.student_id);
      if (!student || student.status !== "Active") throw new HttpError(409, "Only active students may borrow equipment.");
      const dueAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      db.prepare(`
        UPDATE equipment_loans SET status = 'Checked out', checked_out_at = ?, due_at = ?,
          checked_out_by = ?, school_id_verified = 1
        WHERE id = ? AND status = 'Approved'
      `).run(new Date().toISOString(), dueAt, req.authSession.id || null, loanId);
      sendJson(res, 200, { ok: true, due_at: dueAt });
    });
  }

  const itemReturnMatch = pathname.match(/^\/api\/equipment\/items\/(\d+)\/return$/);
  if (itemReturnMatch && req.method === "POST") {
    const itemId = getId(itemReturnMatch[1]);
    const loan = db.prepare(`
      SELECT id, student_id, due_at, status FROM equipment_loans
      WHERE item_id = ? AND status = 'Checked out'
    `).get(itemId);
    if (!loan) throw new HttpError(409, "There is no checked-out loan for this item.");
    const returnedAt = new Date();
    const lateFlag = returnedAt.getTime() > new Date(loan.due_at).getTime();
    db.exec("BEGIN");
    try {
      db.prepare(`
        UPDATE equipment_loans SET status = 'Returned', returned_at = ?, returned_by = ?, late_flag = ?
        WHERE id = ? AND status = 'Checked out'
      `).run(returnedAt.toISOString(), req.authSession.id || null, lateFlag ? 1 : 0, loan.id);
      let suspendedUntil = null;
      if (lateFlag) {
        const account = db.prepare("SELECT borrow_suspended_until FROM users WHERE student_id = ?").get(loan.student_id);
        const newSuspension = new Date(returnedAt.getTime() + 3 * 24 * 60 * 60 * 1000);
        const previousSuspension = account?.borrow_suspended_until ? new Date(account.borrow_suspended_until) : null;
        suspendedUntil = previousSuspension && previousSuspension > newSuspension
          ? previousSuspension.toISOString()
          : newSuspension.toISOString();
        db.prepare("UPDATE users SET borrow_suspended_until = ? WHERE student_id = ?")
          .run(suspendedUntil, loan.student_id);
      }
      db.exec("COMMIT");
      sendJson(res, 200, { ok: true, late_flag: lateFlag, borrow_suspended_until: suspendedUntil });
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return;
  }

  if (req.method === "GET" && pathname === "/api/departments") {
    sendJson(res, 200, db.prepare(`
      SELECT d.*,
        (SELECT COUNT(*) FROM programs p WHERE p.department_id = d.id) AS program_count,
        (SELECT COUNT(*) FROM courses c WHERE c.department_id = d.id) AS course_count
      FROM departments d ORDER BY d.name
    `).all());
    return;
  }
  if (req.method === "POST" && pathname === "/api/departments") {
    return readBody(req).then((body) => {
      const result = db.prepare("INSERT INTO departments (name, code) VALUES (?, ?)").run(
        requiredText(body.name, "Department name"),
        requiredText(body.code, "Department code").toUpperCase(),
      );
      sendJson(res, 201, { id: Number(result.lastInsertRowid) });
    });
  }
  const departmentMatch = pathname.match(/^\/api\/departments\/(\d+)$/);
  if (departmentMatch && req.method === "PUT") {
    return readBody(req).then((body) => {
      const id = getId(departmentMatch[1]);
      ensureExists("departments", id);
      db.prepare("UPDATE departments SET name = ?, code = ? WHERE id = ?").run(
        requiredText(body.name, "Department name"),
        requiredText(body.code, "Department code").toUpperCase(),
        id,
      );
      sendJson(res, 200, { id });
    });
  }
  if (departmentMatch && req.method === "DELETE") {
    const id = getId(departmentMatch[1]);
    ensureExists("departments", id);
    db.prepare("DELETE FROM departments WHERE id = ?").run(id);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "GET" && pathname === "/api/programs") {
    sendJson(res, 200, db.prepare(`
      SELECT p.*, d.name AS department_name,
        (SELECT COUNT(*) FROM students s WHERE s.program_id = p.id) AS student_count
      FROM programs p JOIN departments d ON d.id = p.department_id
      ORDER BY d.name, p.name
    `).all());
    return;
  }
  if (req.method === "POST" && pathname === "/api/programs") {
    return readBody(req).then((body) => {
      const departmentId = getId(body.department_id);
      ensureExists("departments", departmentId);
      const result = db.prepare(`
        INSERT INTO programs (department_id, name, code, degree) VALUES (?, ?, ?, ?)
      `).run(
        departmentId,
        requiredText(body.name, "Program name"),
        requiredText(body.code, "Program code").toUpperCase(),
        optionalText(body.degree),
      );
      sendJson(res, 201, { id: Number(result.lastInsertRowid) });
    });
  }
  const programMatch = pathname.match(/^\/api\/programs\/(\d+)$/);
  if (programMatch && req.method === "PUT") {
    return readBody(req).then((body) => {
      const id = getId(programMatch[1]);
      ensureExists("programs", id);
      const departmentId = getId(body.department_id);
      ensureExists("departments", departmentId);
      db.prepare("UPDATE programs SET department_id = ?, name = ?, code = ?, degree = ? WHERE id = ?").run(
        departmentId,
        requiredText(body.name, "Program name"),
        requiredText(body.code, "Program code").toUpperCase(),
        optionalText(body.degree),
        id,
      );
      sendJson(res, 200, { id });
    });
  }
  if (programMatch && req.method === "DELETE") {
    const id = getId(programMatch[1]);
    ensureExists("programs", id);
    db.prepare("DELETE FROM programs WHERE id = ?").run(id);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "GET" && pathname === "/api/courses") {
    sendJson(res, 200, db.prepare(`
      SELECT c.*, d.name AS department_name
      FROM courses c JOIN departments d ON d.id = c.department_id
      ORDER BY c.code
    `).all());
    return;
  }
  if (req.method === "POST" && pathname === "/api/courses") {
    return readBody(req).then((body) => {
      const departmentId = getId(body.department_id);
      ensureExists("departments", departmentId);
      const result = db.prepare(`
        INSERT INTO courses (department_id, code, title, units, description)
        VALUES (?, ?, ?, ?, ?)
      `).run(
        departmentId,
        requiredText(body.code, "Course code").toUpperCase(),
        requiredText(body.title, "Course title"),
        positiveNumber(body.units || 3, "Units"),
        optionalText(body.description),
      );
      sendJson(res, 201, { id: Number(result.lastInsertRowid) });
    });
  }
  const courseMatch = pathname.match(/^\/api\/courses\/(\d+)$/);
  if (courseMatch && req.method === "PUT") {
    return readBody(req).then((body) => {
      const id = getId(courseMatch[1]);
      ensureExists("courses", id);
      const departmentId = getId(body.department_id);
      ensureExists("departments", departmentId);
      db.prepare(`
        UPDATE courses SET department_id = ?, code = ?, title = ?, units = ?, description = ?
        WHERE id = ?
      `).run(
        departmentId,
        requiredText(body.code, "Course code").toUpperCase(),
        requiredText(body.title, "Course title"),
        positiveNumber(body.units, "Units"),
        optionalText(body.description),
        id,
      );
      sendJson(res, 200, { id });
    });
  }
  if (courseMatch && req.method === "DELETE") {
    const id = getId(courseMatch[1]);
    ensureExists("courses", id);
    db.prepare("DELETE FROM courses WHERE id = ?").run(id);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "GET" && pathname === "/api/sections") {
    const teacherFilter = req.authSession.role === "teacher";
    const sections = db.prepare(`
      SELECT s.*, c.code AS course_code, c.title AS course_title, c.units,
        t.first_name AS teacher_first_name, t.last_name AS teacher_last_name,
        (SELECT COUNT(*) FROM enrollments e WHERE e.section_id = s.id AND e.status = 'Enrolled') AS student_count
      FROM academic_sections s JOIN courses c ON c.id = s.course_id
      LEFT JOIN teachers t ON t.id = s.teacher_id
      ${teacherFilter ? "WHERE s.teacher_id = ?" : ""}
      ORDER BY s.academic_year DESC, s.semester, c.code, s.section_code
    `).all(...(teacherFilter ? [req.authSession.teacher_id] : []));
    sendJson(res, 200, sections);
    return;
  }
  const sectionStudentsMatch = pathname.match(/^\/api\/sections\/(\d+)\/students$/);
  if (sectionStudentsMatch && req.method === "GET") {
    const sectionId = getId(sectionStudentsMatch[1]);
    getAccessibleSection(req, sectionId);
    const students = db.prepare(`
      SELECT e.id AS enrollment_id, e.status AS enrollment_status,
        s.id AS student_id, s.admission_no, s.first_name, s.last_name, s.email, s.year_level,
        p.name AS program_name
      FROM enrollments e JOIN students s ON s.id = e.student_id
      LEFT JOIN programs p ON p.id = s.program_id
      WHERE e.section_id = ?
      ORDER BY s.last_name, s.first_name
    `).all(sectionId);
    sendJson(res, 200, students);
    return;
  }
  if (req.method === "POST" && pathname === "/api/sections") {
    return readBody(req).then((body) => {
      const courseId = getId(body.course_id);
      ensureExists("courses", courseId);
      const teacherId = body.teacher_id ? getId(body.teacher_id) : null;
      if (teacherId) ensureExists("teachers", teacherId);
      const capacity = body.capacity === "" || body.capacity === undefined || body.capacity === null
        ? null
        : getId(body.capacity);
      const result = db.prepare(`
        INSERT INTO academic_sections
          (course_id, teacher_id, section_code, academic_year, semester, room, schedule, capacity)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        courseId,
        teacherId,
        requiredText(body.section_code, "Section code"),
        requiredText(body.academic_year, "Academic year"),
        requiredText(body.semester, "Semester"),
        optionalText(body.room),
        optionalText(body.schedule),
        capacity,
      );
      sendJson(res, 201, { id: Number(result.lastInsertRowid) });
    });
  }
  const sectionMatch = pathname.match(/^\/api\/sections\/(\d+)$/);
  if (sectionMatch && req.method === "PUT") {
    return readBody(req).then((body) => {
      const id = getId(sectionMatch[1]);
      ensureExists("academic_sections", id);
      const courseId = getId(body.course_id);
      ensureExists("courses", courseId);
      const teacherId = body.teacher_id ? getId(body.teacher_id) : null;
      if (teacherId) ensureExists("teachers", teacherId);
      const capacity = body.capacity === "" || body.capacity === undefined || body.capacity === null
        ? null
        : getId(body.capacity);
      db.prepare(`
        UPDATE academic_sections SET course_id = ?, teacher_id = ?, section_code = ?,
          academic_year = ?, semester = ?, room = ?, schedule = ?, capacity = ?
        WHERE id = ?
      `).run(
        courseId,
        teacherId,
        requiredText(body.section_code, "Section code"),
        requiredText(body.academic_year, "Academic year"),
        requiredText(body.semester, "Semester"),
        optionalText(body.room),
        optionalText(body.schedule),
        capacity,
        id,
      );
      sendJson(res, 200, { id });
    });
  }
  if (sectionMatch && req.method === "DELETE") {
    const id = getId(sectionMatch[1]);
    ensureExists("academic_sections", id);
    db.prepare("DELETE FROM academic_sections WHERE id = ?").run(id);
    sendJson(res, 200, { ok: true });
    return;
  }
  const sectionAttendanceMatch = pathname.match(/^\/api\/sections\/(\d+)\/attendance$/);
  if (sectionAttendanceMatch && req.method === "GET") {
    const sectionId = getId(sectionAttendanceMatch[1]);
    getAccessibleSection(req, sectionId);
    const date = validDate(searchParams.get("date") || new Date().toISOString().slice(0, 10), "Date");
    const records = db.prepare(`
      SELECT e.student_id, e.id AS enrollment_id, s.admission_no, s.first_name, s.last_name,
        a.status
      FROM enrollments e JOIN students s ON s.id = e.student_id
      LEFT JOIN section_attendance a ON a.enrollment_id = e.id AND a.attendance_date = ?
      WHERE e.section_id = ? AND e.status = 'Enrolled' AND s.status = 'Active'
      ORDER BY s.last_name, s.first_name
    `).all(date, sectionId);
    sendJson(res, 200, records);
    return;
  }
  if (sectionAttendanceMatch && req.method === "POST") {
    return readBody(req).then((body) => {
      const sectionId = getId(sectionAttendanceMatch[1]);
      getAccessibleSection(req, sectionId);
      const date = validDate(body.date, "Date");
      if (!Array.isArray(body.records) || body.records.length > 1000) {
        throw new HttpError(400, "Attendance records must be an array of up to 1000 entries.");
      }
      const save = db.prepare(`
        INSERT INTO section_attendance (enrollment_id, attendance_date, status)
        VALUES (?, ?, ?)
        ON CONFLICT(enrollment_id, attendance_date) DO UPDATE SET status = excluded.status
      `);
      db.exec("BEGIN");
      try {
        for (const record of body.records) {
          const studentId = getId(record.student_id);
          const enrollment = db.prepare(`
            SELECT id FROM enrollments
            WHERE student_id = ? AND section_id = ? AND status = 'Enrolled'
          `).get(studentId, sectionId);
          if (!enrollment) throw new HttpError(400, "Attendance can only be recorded for enrolled students.");
          save.run(enrollment.id, date, enumValue(record.status, ["Present", "Absent", "Late"], "Attendance status"));
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      sendJson(res, 200, { saved: body.records.length });
    });
  }

  if (req.method === "GET" && pathname === "/api/enrollments") {
    const sectionId = searchParams.get("section_id") ? getId(searchParams.get("section_id")) : null;
    const enrollments = db.prepare(`
      SELECT e.*, s.admission_no, s.first_name, s.last_name, s.year_level,
        p.name AS program_name
      FROM enrollments e JOIN students s ON s.id = e.student_id
      LEFT JOIN programs p ON p.id = s.program_id
      WHERE ? IS NULL OR e.section_id = ?
      ORDER BY e.status, s.last_name, s.first_name
    `).all(sectionId, sectionId);
    sendJson(res, 200, enrollments);
    return;
  }
  if (req.method === "POST" && pathname === "/api/enrollments") {
    return readBody(req).then((body) => {
      const studentId = getId(body.student_id);
      const sectionId = getId(body.section_id);
      ensureExists("students", studentId);
      const section = db.prepare("SELECT capacity FROM academic_sections WHERE id = ?").get(sectionId);
      if (!section) throw new HttpError(404, "Section not found.");
      if (section.capacity !== null) {
        const enrolled = db.prepare(`
          SELECT COUNT(*) AS count FROM enrollments WHERE section_id = ? AND status = 'Enrolled'
        `).get(sectionId).count;
        if (enrolled >= section.capacity) throw new HttpError(409, "This section has reached its enrollment capacity.");
      }
      const result = db.prepare(`
        INSERT INTO enrollments (student_id, section_id) VALUES (?, ?)
      `).run(studentId, sectionId);
      sendJson(res, 201, { id: Number(result.lastInsertRowid) });
    });
  }
  const enrollmentMatch = pathname.match(/^\/api\/enrollments\/(\d+)$/);
  if (enrollmentMatch && req.method === "DELETE") {
    const id = getId(enrollmentMatch[1]);
    ensureExists("enrollments", id);
    db.prepare("UPDATE enrollments SET status = 'Dropped' WHERE id = ?").run(id);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "GET" && pathname === "/api/signup-requests") {
    const requests = db.prepare(`
      SELECT id, email, role, first_name, last_name, admission_no, requested_at
      FROM signup_requests WHERE status = 'Pending'
      ORDER BY requested_at, id
    `).all();
    sendJson(res, 200, requests.map((signup) => ({
      ...signup,
      profile_matched: Boolean(findSignupProfile(signup)),
    })));
    return;
  }
  const signupReviewMatch = pathname.match(/^\/api\/signup-requests\/(\d+)\/(approve|reject)$/);
  if (signupReviewMatch && req.method === "POST") {
    const requestId = getId(signupReviewMatch[1]);
    const action = signupReviewMatch[2];
    const signup = db.prepare(`
      SELECT id, email, password_salt, password_hash, role, first_name, last_name, admission_no, status
      FROM signup_requests WHERE id = ?
    `).get(requestId);
    if (!signup || signup.status !== "Pending") throw new HttpError(404, "Pending signup request not found.");
    if (action === "reject") {
      db.prepare(`
        UPDATE signup_requests SET status = 'Rejected', reviewed_at = datetime('now'), reviewed_by = ?
        WHERE id = ? AND status = 'Pending'
      `).run(req.authSession.id || null, requestId);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (!findSignupProfile(signup)) {
      throw new HttpError(409, "No existing student or faculty profile matches this signup. Verify the profile email, name, and student ID first.");
    }
    activateSignup(signup, req.authSession.id || null);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "GET" && pathname === "/api/accounts") {
    sendJson(res, 200, db.prepare(`
      SELECT u.id, u.email, u.role, u.is_active, u.student_id, u.teacher_id,
        s.first_name AS student_first_name, s.last_name AS student_last_name,
        t.first_name AS teacher_first_name, t.last_name AS teacher_last_name
      FROM users u LEFT JOIN students s ON s.id = u.student_id
      LEFT JOIN teachers t ON t.id = u.teacher_id
      ORDER BY u.role, u.email
    `).all());
    return;
  }
  if (req.method === "POST" && pathname === "/api/accounts") {
    return readBody(req).then((body) => {
      const role = enumValue(body.role, ["teacher", "student"], "Account role");
      const email = emailAddress(body.email);
      const password = requiredText(body.password, "Initial password");
      if (password.length < 12 || password.length > 1024) {
        throw new HttpError(400, "Initial passwords must be between 12 and 1024 characters.");
      }
      const teacherId = role === "teacher" ? getId(body.teacher_id) : null;
      const studentId = role === "student" ? getId(body.student_id) : null;
      if (teacherId) ensureExists("teachers", teacherId);
      if (studentId) ensureExists("students", studentId);
      const linkedAccount = teacherId
        ? db.prepare("SELECT id FROM users WHERE teacher_id = ?").get(teacherId)
        : db.prepare("SELECT id FROM users WHERE student_id = ?").get(studentId);
      if (linkedAccount) throw new HttpError(409, "This profile already has a login account.");
      const credentials = hashPassword(password);
      const result = db.prepare(`
        INSERT INTO users (email, password_salt, password_hash, role, teacher_id, student_id)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(email, credentials.salt, credentials.hash, role, teacherId, studentId);
      sendJson(res, 201, { id: Number(result.lastInsertRowid) });
    });
  }
  const accountMatch = pathname.match(/^\/api\/accounts\/(\d+)$/);
  if (accountMatch && req.method === "PUT") {
    return readBody(req).then((body) => {
      const id = getId(accountMatch[1]);
      const account = db.prepare("SELECT role, is_active FROM users WHERE id = ?").get(id);
      if (!account) throw new HttpError(404, "Account not found.");
      if (account.role === "admin") throw new HttpError(403, "The environment-managed administrator account cannot be changed here.");
      if (body.is_active !== undefined && typeof body.is_active !== "boolean") {
        throw new HttpError(400, "Account active status must be true or false.");
      }
      const isActive = body.is_active === undefined ? account.is_active : body.is_active ? 1 : 0;
      if (body.password) {
        const password = requiredText(body.password, "Password");
        if (password.length < 12 || password.length > 1024) {
          throw new HttpError(400, "Passwords must be between 12 and 1024 characters.");
        }
        const credentials = hashPassword(password);
        db.prepare("UPDATE users SET password_salt = ?, password_hash = ?, is_active = ? WHERE id = ?")
          .run(credentials.salt, credentials.hash, isActive, id);
      } else {
        db.prepare("UPDATE users SET is_active = ? WHERE id = ?").run(isActive, id);
      }
      sendJson(res, 200, { id });
    });
  }

  if (pathname === "/api/students" && req.method === "GET") {
    const search = (searchParams.get("search") || "").trim();
    const term = `%${search}%`;
    const students = db.prepare(`
      SELECT s.*, p.name AS program_name, p.code AS program_code, d.name AS department_name
      FROM students s
      LEFT JOIN programs p ON p.id = s.program_id
      LEFT JOIN departments d ON d.id = p.department_id
      WHERE ? = '' OR s.admission_no LIKE ? OR s.first_name LIKE ? OR
        s.last_name LIKE ? OR s.guardian_name LIKE ? OR s.guardian_phone LIKE ? OR
        p.name LIKE ? OR p.code LIKE ?
      ORDER BY s.last_name, s.first_name
    `).all(search, term, term, term, term, term, term, term);
    sendJson(res, 200, students);
    return;
  }

  if (pathname === "/api/students" && req.method === "POST") {
    return readBody(req).then((body) => {
      const classId = body.class_id ? getId(body.class_id) : null;
      if (classId) ensureExists("classes", classId);
      const programId = body.program_id ? getId(body.program_id) : null;
      if (programId) ensureExists("programs", programId);
      const yearLevel = body.year_level ? getId(body.year_level) : null;
      if (yearLevel !== null && yearLevel > 8) throw new HttpError(400, "Year level must be between 1 and 8.");
      const result = db.prepare(`
        INSERT INTO students
          (admission_no, first_name, last_name, gender, date_of_birth, guardian_name,
           guardian_phone, email, status, class_id, program_id, year_level)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        requiredText(body.admission_no, "Admission number"),
        requiredText(body.first_name, "First name"),
        requiredText(body.last_name, "Last name"),
        enumValue(body.gender || "Not specified", ["Female", "Male", "Other", "Not specified"], "Gender"),
        optionalText(body.date_of_birth),
        optionalText(body.guardian_name),
        optionalText(body.guardian_phone),
        optionalText(body.email),
        enumValue(body.status || "Active", ["Active", "Inactive"], "Status"),
        classId,
        programId,
        yearLevel,
      );
      sendJson(res, 201, { id: Number(result.lastInsertRowid) });
    });
  }

  const studentMatch = pathname.match(/^\/api\/students\/(\d+)$/);
  if (studentMatch && req.method === "PUT") {
    return readBody(req).then((body) => {
      const id = getId(studentMatch[1]);
      ensureExists("students", id);
      const classId = body.class_id ? getId(body.class_id) : null;
      if (classId) ensureExists("classes", classId);
      const programId = body.program_id ? getId(body.program_id) : null;
      if (programId) ensureExists("programs", programId);
      const yearLevel = body.year_level ? getId(body.year_level) : null;
      if (yearLevel !== null && yearLevel > 8) throw new HttpError(400, "Year level must be between 1 and 8.");
      db.prepare(`
        UPDATE students SET admission_no = ?, first_name = ?, last_name = ?, gender = ?,
          date_of_birth = ?, guardian_name = ?, guardian_phone = ?, email = ?, status = ?,
          class_id = ?, program_id = ?, year_level = ?
        WHERE id = ?
      `).run(
        requiredText(body.admission_no, "Admission number"),
        requiredText(body.first_name, "First name"),
        requiredText(body.last_name, "Last name"),
        enumValue(body.gender || "Not specified", ["Female", "Male", "Other", "Not specified"], "Gender"),
        optionalText(body.date_of_birth),
        optionalText(body.guardian_name),
        optionalText(body.guardian_phone),
        optionalText(body.email),
        enumValue(body.status || "Active", ["Active", "Inactive"], "Status"),
        classId,
        programId,
        yearLevel,
        id,
      );
      sendJson(res, 200, { id });
    });
  }
  if (studentMatch && req.method === "DELETE") {
    const id = getId(studentMatch[1]);
    ensureExists("students", id);
    db.prepare("DELETE FROM students WHERE id = ?").run(id);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/teachers" && req.method === "GET") {
    sendJson(res, 200, db.prepare(`
      SELECT t.*, d.name AS department_name
      FROM teachers t LEFT JOIN departments d ON d.id = t.department_id
      ORDER BY t.last_name, t.first_name
    `).all());
    return;
  }
  if (pathname === "/api/teachers" && req.method === "POST") {
    return readBody(req).then((body) => {
      const departmentId = body.department_id ? getId(body.department_id) : null;
      if (departmentId) ensureExists("departments", departmentId);
      const result = db.prepare(`
        INSERT INTO teachers (first_name, last_name, subject, email, phone, department_id)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        requiredText(body.first_name, "First name"),
        requiredText(body.last_name, "Last name"),
        requiredText(body.subject, "Subject"),
        optionalText(body.email),
        optionalText(body.phone),
        departmentId,
      );
      sendJson(res, 201, { id: Number(result.lastInsertRowid) });
    });
  }
  const teacherMatch = pathname.match(/^\/api\/teachers\/(\d+)$/);
  if (teacherMatch && req.method === "PUT") {
    return readBody(req).then((body) => {
      const id = getId(teacherMatch[1]);
      ensureExists("teachers", id);
      const departmentId = body.department_id ? getId(body.department_id) : null;
      if (departmentId) ensureExists("departments", departmentId);
      db.prepare(`
        UPDATE teachers SET first_name = ?, last_name = ?, subject = ?, email = ?, phone = ?, department_id = ?
        WHERE id = ?
      `).run(
        requiredText(body.first_name, "First name"),
        requiredText(body.last_name, "Last name"),
        requiredText(body.subject, "Subject"),
        optionalText(body.email),
        optionalText(body.phone),
        departmentId,
        id,
      );
      sendJson(res, 200, { id });
    });
  }
  if (teacherMatch && req.method === "DELETE") {
    const id = getId(teacherMatch[1]);
    ensureExists("teachers", id);
    db.prepare("DELETE FROM teachers WHERE id = ?").run(id);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/classes" && req.method === "GET") {
    sendJson(res, 200, db.prepare(`
      SELECT c.*, t.first_name AS teacher_first_name, t.last_name AS teacher_last_name,
        (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id) AS student_count
      FROM classes c LEFT JOIN teachers t ON t.id = c.teacher_id
      ORDER BY c.grade, c.section
    `).all());
    return;
  }
  if (pathname === "/api/classes" && req.method === "POST") {
    return readBody(req).then((body) => {
      const teacherId = body.teacher_id ? getId(body.teacher_id) : null;
      if (teacherId) ensureExists("teachers", teacherId);
      const result = db.prepare(`
        INSERT INTO classes (name, grade, section, room, teacher_id, academic_year)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        requiredText(body.name, "Class name"),
        requiredText(body.grade, "Grade"),
        requiredText(body.section, "Section"),
        optionalText(body.room),
        teacherId,
        requiredText(body.academic_year, "Academic year"),
      );
      sendJson(res, 201, { id: Number(result.lastInsertRowid) });
    });
  }
  const classMatch = pathname.match(/^\/api\/classes\/(\d+)$/);
  if (classMatch && req.method === "PUT") {
    return readBody(req).then((body) => {
      const id = getId(classMatch[1]);
      ensureExists("classes", id);
      const teacherId = body.teacher_id ? getId(body.teacher_id) : null;
      if (teacherId) ensureExists("teachers", teacherId);
      db.prepare(`
        UPDATE classes SET name = ?, grade = ?, section = ?, room = ?, teacher_id = ?,
          academic_year = ? WHERE id = ?
      `).run(
        requiredText(body.name, "Class name"),
        requiredText(body.grade, "Grade"),
        requiredText(body.section, "Section"),
        optionalText(body.room),
        teacherId,
        requiredText(body.academic_year, "Academic year"),
        id,
      );
      sendJson(res, 200, { id });
    });
  }
  if (classMatch && req.method === "DELETE") {
    const id = getId(classMatch[1]);
    ensureExists("classes", id);
    db.prepare("DELETE FROM classes WHERE id = ?").run(id);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/attendance" && req.method === "GET") {
    const date = validDate(searchParams.get("date") || new Date().toISOString().slice(0, 10), "Date");
    const records = db.prepare(`
      SELECT s.id AS student_id, s.admission_no, s.first_name, s.last_name,
        c.name AS class_name, c.grade, c.section, a.status
      FROM students s
      LEFT JOIN classes c ON c.id = s.class_id
      LEFT JOIN attendance a ON a.student_id = s.id AND a.attendance_date = ?
      WHERE s.status = 'Active'
      ORDER BY c.grade, c.section, s.last_name, s.first_name
    `).all(date);
    sendJson(res, 200, records);
    return;
  }
  if (pathname === "/api/attendance" && req.method === "POST") {
    return readBody(req).then((body) => {
      const date = validDate(body.date, "Date");
      if (!Array.isArray(body.records) || body.records.length > 1000) {
        throw new HttpError(400, "Attendance records must be an array of up to 1000 entries.");
      }
      const save = db.prepare(`
        INSERT INTO attendance (student_id, attendance_date, status) VALUES (?, ?, ?)
        ON CONFLICT(student_id, attendance_date) DO UPDATE SET status = excluded.status
      `);
      db.exec("BEGIN");
      try {
        for (const record of body.records) {
          const studentId = getId(record.student_id);
          ensureExists("students", studentId);
          save.run(studentId, date, enumValue(record.status, ["Present", "Absent", "Late"], "Attendance status"));
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      sendJson(res, 200, { saved: body.records.length });
    });
  }

  if (pathname === "/api/fees" && req.method === "GET") {
    const fees = db.prepare(`
      SELECT f.*, s.admission_no, s.first_name, s.last_name,
        ROUND(f.amount_due - f.amount_paid, 2) AS balance,
        CASE WHEN f.amount_paid >= f.amount_due THEN 'Paid'
          WHEN f.amount_paid > 0 THEN 'Partial' ELSE 'Unpaid' END AS status
      FROM fee_invoices f JOIN students s ON s.id = f.student_id
      ORDER BY f.due_date DESC, s.last_name, s.first_name
    `).all();
    sendJson(res, 200, fees);
    return;
  }
  const feePaymentsMatch = pathname.match(/^\/api\/fees\/(\d+)\/payments$/);
  if (feePaymentsMatch && req.method === "GET") {
    const invoiceId = getId(feePaymentsMatch[1]);
    ensureExists("fee_invoices", invoiceId);
    sendJson(res, 200, db.prepare(`
      SELECT id, amount, payment_date, reference, created_at
      FROM fee_payments WHERE invoice_id = ? ORDER BY payment_date DESC, id DESC
    `).all(invoiceId));
    return;
  }
  if (pathname === "/api/fees" && req.method === "POST") {
    return readBody(req).then((body) => {
      const studentId = getId(body.student_id);
      ensureExists("students", studentId);
      const result = db.prepare(`
        INSERT INTO fee_invoices (student_id, term, amount_due, due_date)
        VALUES (?, ?, ?, ?)
      `).run(
        studentId,
        requiredText(body.term, "Term"),
        positiveMoney(body.amount_due, "Amount due"),
        validDate(body.due_date, "Due date"),
      );
      sendJson(res, 201, { id: Number(result.lastInsertRowid) });
    });
  }
  const feeMatch = pathname.match(/^\/api\/fees\/(\d+)\/payments$/);
  if (feeMatch && req.method === "POST") {
    return readBody(req).then((body) => {
      const id = getId(feeMatch[1]);
      const invoice = db.prepare("SELECT amount_due, amount_paid FROM fee_invoices WHERE id = ?").get(id);
      if (!invoice) throw new HttpError(404, "Fee invoice not found.");
      const amount = positiveMoney(body.amount, "Payment amount");
      const outstandingCents = Math.round(invoice.amount_due * 100) - Math.round(invoice.amount_paid * 100);
      if (Math.round(amount * 100) > outstandingCents) {
        throw new HttpError(400, "Payment cannot exceed the outstanding balance.");
      }
      const paymentDate = validDate(body.payment_date || new Date().toISOString().slice(0, 10), "Payment date");
      db.exec("BEGIN");
      try {
        db.prepare("UPDATE fee_invoices SET amount_paid = ROUND(amount_paid + ?, 2) WHERE id = ?").run(amount, id);
        db.prepare(`
          INSERT INTO fee_payments (invoice_id, amount, payment_date, reference)
          VALUES (?, ?, ?, ?)
        `).run(id, amount, paymentDate, optionalText(body.reference));
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      sendJson(res, 200, { ok: true });
    });
  }

  sendJson(res, 404, { error: "API route not found." });
}

const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

function serveStatic(req, res, pathname) {
  let requestedPath;
  try {
    requestedPath = ["/", "/admin", "/admin/"].includes(pathname)
      ? "index.html"
      : decodeURIComponent(pathname).slice(1);
  } catch {
    sendJson(res, 400, { error: "Invalid file path." });
    return;
  }
  const filePath = path.resolve(PUBLIC_DIR, requestedPath);
  if (!filePath.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    sendJson(res, 400, { error: "Invalid file path." });
    return;
  }
  fs.readFile(filePath, (error, contents) => {
    if (error) {
      sendJson(res, error.code === "ENOENT" ? 404 : 500, { error: "File not found." });
      return;
    }
    res.writeHead(200, {
      ...securityHeaders(),
      "Content-Type": contentTypes[path.extname(filePath)] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    if (req.method === "HEAD") {
      res.end();
    } else {
      res.end(contents);
    }
  });
}

const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url, `http://${HOST}:${PORT}`);
  } catch {
    sendJson(res, 400, { error: "Invalid request URL." });
    return;
  }

  if (url.pathname.startsWith("/api/")) {
    if (!authorizeApiRequest(req, res, url)) return;
    Promise.resolve().then(() => handleApi(req, res, url)).catch((error) => {
      if (res.headersSent || res.destroyed) return;
      const databaseMessage = error.message || "";
      const isConstraintError = error.code === "ERR_SQLITE_ERROR" &&
        /^(UNIQUE|FOREIGN KEY|CHECK) constraint failed/.test(databaseMessage);
      const status = error instanceof HttpError ? error.status : isConstraintError ? 400 : 500;
      const message = error instanceof HttpError
        ? error.message
        : /^UNIQUE constraint failed/.test(databaseMessage)
          ? "A record with that unique value already exists."
          : /^FOREIGN KEY constraint failed/.test(databaseMessage)
            ? "This record is still in use and cannot be removed."
            : /^CHECK constraint failed/.test(databaseMessage)
              ? "One or more values are outside the allowed range."
              : "The request could not be completed.";
      if (status >= 500) console.error(error);
      sendJson(res, status, { error: message });
    });
    return;
  }

  if (req.method === "GET" || req.method === "HEAD") {
    serveStatic(req, res, url.pathname);
    return;
  }
  sendJson(res, 405, { error: "Method not allowed." });
});

server.listen(PORT, HOST, () => {
  console.log(`School management system is running at http://${HOST}:${PORT}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
  });
}

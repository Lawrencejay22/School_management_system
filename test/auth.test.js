const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { mkdtempSync, rmSync } = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { tmpdir } = require("node:os");
const { setTimeout: delay } = require("node:timers/promises");
const { after, before, test } = require("node:test");

const root = path.join(__dirname, "..");
const adminEmail = "admin@college.test";
const adminPassword = "test-admin-password-2026";
let server;
let dataDirectory;
let baseUrl;
let sessionCookie;
let csrfToken;

async function request(pathname, method = "GET", body, includeCsrf = true) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (sessionCookie) headers.Cookie = sessionCookie;
  if (includeCsrf && csrfToken) headers["X-CSRF-Token"] = csrfToken;
  let response;
  try {
    response = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    throw new Error(`${method} ${pathname} failed: ${error.message}`, { cause: error });
  }
  const payload = await response.json();
  return { response, payload };
}

async function signIn(email, role, password) {
  const result = await request("/api/auth/login", "POST", { email, role, password }, false);
  assert.equal(result.response.status, 200, result.payload.error);
  sessionCookie = result.response.headers.get("set-cookie").split(";")[0];
  csrfToken = result.payload.csrfToken;
  return result.payload.user;
}

async function signOut() {
  await request("/api/auth/logout", "POST", {});
  sessionCookie = null;
  csrfToken = null;
}

async function post(pathname, body) {
  const result = await request(pathname, "POST", body);
  assert.equal(result.response.status, 201, result.payload.error);
  return result.payload;
}

before(async () => {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));

  dataDirectory = mkdtempSync(path.join(tmpdir(), "schooldesk-auth-test-"));
  baseUrl = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [path.join(root, "server.js")], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: "production",
      ADMIN_EMAIL: adminEmail,
      ADMIN_PASSWORD: adminPassword,
      HOST: "127.0.0.1",
      PORT: String(port),
      SCHOOL_DB_PATH: path.join(dataDirectory, "school.sqlite"),
    },
    stdio: "ignore",
  });

  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`Test server exited with code ${server.exitCode}.`);
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      await delay(100);
    }
  }
  throw new Error("Test server did not start.");
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill();
    await Promise.race([
      new Promise((resolve) => server.once("exit", resolve)),
      delay(5000),
    ]);
  }
  if (dataDirectory) rmSync(dataDirectory, { recursive: true, force: true });
});

test("production role accounts have separated, scoped access", async () => {
  const status = await request("/api/auth/status");
  assert.equal(status.payload.enabled, true);
  assert.equal(status.payload.authenticated, false);
  assert.equal((await request("/api/students")).response.status, 401);
  assert.equal((await request("/api/health")).response.status, 200);
  const adminPage = await fetch(`${baseUrl}/admin`);
  assert.equal(adminPage.status, 200);
  assert.match(adminPage.headers.get("content-type"), /text\/html/);
  assert.match(await adminPage.text(), /src="\/app\.js"/);

  const rejected = await request("/api/auth/login", "POST", {
    email: adminEmail, role: "admin", password: "incorrect-password",
  }, false);
  assert.equal(rejected.response.status, 401);

  const admin = await signIn(adminEmail, "admin", adminPassword);
  assert.equal(admin.role, "admin");
  assert.match((await request("/api/auth/status")).payload.csrfToken, /^[\w-]+$/);
  assert.equal((await request("/api/portal/summary")).response.status, 200);

  const noCsrf = await request("/api/departments", "POST", { name: "Arts", code: "ART" }, false);
  assert.equal(noCsrf.response.status, 403);

  const department = await post("/api/departments", { name: "Engineering", code: "ENG" });
  const program = await post("/api/programs", {
    department_id: department.id, name: "Computer Science", code: "BSCS", degree: "Bachelor",
  });
  const courseA = await post("/api/courses", {
    department_id: department.id, code: "CS101", title: "Programming", units: 3,
  });
  const courseB = await post("/api/courses", {
    department_id: department.id, code: "CS202", title: "Data Structures", units: 3,
  });
  const teacherA = await post("/api/teachers", {
    first_name: "Taylor", last_name: "Teacher", subject: "Computer Science", email: "taylor@college.test",
    department_id: department.id,
  });
  const teacherB = await post("/api/teachers", {
    first_name: "Jordan", last_name: "Teacher", subject: "Computer Science", email: "jordan@college.test",
    department_id: department.id,
  });
  const studentA = await post("/api/students", {
    admission_no: "COL-001", first_name: "Avery", last_name: "Student", email: "avery@college.test",
    program_id: program.id, year_level: 1,
  });
  const studentB = await post("/api/students", {
    admission_no: "COL-002", first_name: "Riley", last_name: "Student", email: "riley@college.test",
    program_id: program.id, year_level: 2,
  });
  const sectionA = await post("/api/sections", {
    course_id: courseA.id, teacher_id: teacherA.id, section_code: "A",
    academic_year: "2026-2027", semester: "1st Semester",
  });
  const sectionB = await post("/api/sections", {
    course_id: courseB.id, teacher_id: teacherB.id, section_code: "B",
    academic_year: "2026-2027", semester: "1st Semester",
  });
  await post("/api/enrollments", { student_id: studentA.id, section_id: sectionA.id });
  await post("/api/enrollments", { student_id: studentB.id, section_id: sectionB.id });
  await post("/api/fees", {
    student_id: studentA.id, term: "2026-2027 Semester 1", amount_due: 12000, due_date: "2026-09-01",
  });
  await post("/api/fees", {
    student_id: studentB.id, term: "2026-2027 Semester 1", amount_due: 15000, due_date: "2026-09-01",
  });
  await post("/api/accounts", {
    role: "teacher", email: "taylor@college.test", password: "teacher-password-123",
    teacher_id: teacherA.id,
  });
  await post("/api/accounts", {
    role: "teacher", email: "jordan@college.test", password: "teacher-password-123",
    teacher_id: teacherB.id,
  });
  await post("/api/accounts", {
    role: "student", email: "avery@college.test", password: "student-password-123",
    student_id: studentA.id,
  });
  await post("/api/accounts", {
    role: "student", email: "riley@college.test", password: "student-password-123",
    student_id: studentB.id,
  });
  await signOut();

  const teacher = await signIn("taylor@college.test", "teacher", "teacher-password-123");
  assert.equal(teacher.role, "teacher");
  assert.equal((await request("/api/accounts")).response.status, 403);
  const teacherSections = await request("/api/sections");
  assert.equal(teacherSections.response.status, 200);
  assert.deepEqual(teacherSections.payload.map((section) => section.id), [sectionA.id]);
  assert.equal((await request(`/api/sections/${sectionB.id}/students`)).response.status, 403);
  const roster = await request(`/api/sections/${sectionA.id}/students`);
  assert.equal(roster.response.status, 200);
  assert.deepEqual(roster.payload.map((student) => student.student_id), [studentA.id]);
  const savedAttendance = await request(`/api/sections/${sectionA.id}/attendance`, "POST", {
    date: "2026-08-03", records: [{ student_id: studentA.id, status: "Present" }],
  });
  assert.equal(savedAttendance.response.status, 200);
  assert.equal(savedAttendance.payload.saved, 1);
  const forbiddenAttendance = await request(`/api/sections/${sectionB.id}/attendance`, "POST", {
    date: "2026-08-03", records: [{ student_id: studentB.id, status: "Present" }],
  });
  assert.equal(forbiddenAttendance.response.status, 403);
  assert.equal((await request("/api/portal/summary")).response.status, 200);
  await signOut();

  const student = await signIn("avery@college.test", "student", "student-password-123");
  assert.equal(student.role, "student");
  assert.equal((await request("/api/students")).response.status, 403);
  const profile = await request("/api/portal/profile");
  assert.equal(profile.response.status, 200);
  assert.equal(profile.payload.id, studentA.id);
  const ownSections = await request("/api/portal/sections");
  assert.deepEqual(ownSections.payload.map((section) => section.id), [sectionA.id]);
  const ownAttendance = await request("/api/portal/attendance");
  assert.equal(ownAttendance.payload.length, 1);
  assert.equal(ownAttendance.payload[0].course_code, "CS101");
  const ownFees = await request("/api/portal/fees");
  assert.equal(ownFees.payload.length, 1);
  assert.equal(ownFees.payload[0].amount_due, 12000);
  assert.equal((await request("/api/fees")).response.status, 403);
  assert.equal((await request("/api/portal/summary")).response.status, 200);
  await signOut();

  const login = await request("/api/auth/login", "POST", {
    email: adminEmail, role: "admin", password: adminPassword,
  }, false);
  assert.equal(login.response.status, 200);
  sessionCookie = login.response.headers.get("set-cookie").split(";")[0];
  csrfToken = login.payload.csrfToken;
  assert.match(login.response.headers.get("set-cookie"), /HttpOnly/);
  assert.match(login.response.headers.get("set-cookie"), /SameSite=Strict/);
  assert.match(login.response.headers.get("set-cookie"), /Secure/);
  await signOut();
  assert.equal((await request("/api/students")).response.status, 401);
});

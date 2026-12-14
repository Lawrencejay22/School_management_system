const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const { mkdtempSync, rmSync } = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { tmpdir } = require("node:os");
const { setTimeout: delay } = require("node:timers/promises");
const { after, before, test } = require("node:test");

const root = path.join(__dirname, "..");
const adminEmail = "admin@features.test";
const adminPassword = "test-admin-password-features";
const studentEmail = "student@features.test";
const teacherEmail = "teacher@features.test";
const studentPassword = "student-password-features";
const teacherPassword = "teacher-password-features";
let server;
let dataDirectory;
let databasePath;
let baseUrl;
let sessionCookie;
let csrfToken;

async function request(pathname, method = "GET", body, includeCsrf = true) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (sessionCookie) headers.Cookie = sessionCookie;
  if (includeCsrf && csrfToken) headers["X-CSRF-Token"] = csrfToken;
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { response, payload: await response.json() };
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

async function post(pathname, body, expectedStatus = 201) {
  const result = await request(pathname, "POST", body);
  assert.equal(result.response.status, expectedStatus, result.payload.error);
  return result.payload;
}

before(async () => {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));

  dataDirectory = mkdtempSync(path.join(tmpdir(), "schooldesk-features-test-"));
  databasePath = path.join(dataDirectory, "school.sqlite");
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
      SCHOOL_DB_PATH: databasePath,
    },
    stdio: "ignore",
  });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`Test server exited with code ${server.exitCode}.`);
    try {
      if ((await fetch(`${baseUrl}/api/health`)).ok) return;
    } catch {
      await delay(100);
    }
  }
  throw new Error("Feature test server did not start.");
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

test("matching signups activate immediately and unmatched requests remain reviewable", async () => {
  const pendingStudentSignup = await request("/api/auth/signup", "POST", {
    role: "student", first_name: "Mina", last_name: "Learner",
    email: studentEmail, admission_no: "STU-QR-01", password: studentPassword,
  }, false);
  assert.equal(pendingStudentSignup.response.status, 202);
  assert.equal((await request("/api/auth/login", "POST", {
    email: studentEmail, role: "student", password: studentPassword,
  }, false)).response.status, 403);

  const teacherSignup = await request("/api/auth/signup", "POST", {
    role: "teacher", first_name: "Chris", last_name: "Faculty",
    email: teacherEmail, password: teacherPassword,
  }, false);
  assert.equal(teacherSignup.response.status, 202);
  assert.equal((await request("/api/auth/signup", "POST", {
    role: "admin", first_name: "Admin", last_name: "Signup", email: "malicious@features.test",
    password: "admin-signup-password",
  }, false)).response.status, 400);
  assert.equal((await request("/api/signup-requests")).response.status, 401);

  await signIn(adminEmail, "admin", adminPassword);
  const student = await post("/api/students", {
    admission_no: "STU-QR-01", first_name: "Mina", last_name: "Learner", email: studentEmail,
  });
  const teacher = await post("/api/teachers", {
    first_name: "Chris", last_name: "Faculty", subject: "Library services", email: teacherEmail,
  });
  const profilesBeforeApproval = await request("/api/students");
  assert.equal(profilesBeforeApproval.payload.length, 1);
  assert.equal(profilesBeforeApproval.payload[0].email, studentEmail);

  const pending = await request("/api/signup-requests");
  assert.equal(pending.response.status, 200);
  assert.equal(pending.payload.length, 2);
  assert.ok(pending.payload.every((signup) => signup.profile_matched));

  await signOut();
  const activatedStudent = await signIn(studentEmail, "student", studentPassword);
  assert.equal(activatedStudent.student_id, student.id);
  await signOut();
  const activatedTeacher = await signIn(teacherEmail, "teacher", teacherPassword);
  assert.equal(activatedTeacher.teacher_id, teacher.id);
  await signOut();
  await signIn(adminEmail, "admin", adminPassword);
  assert.equal((await request("/api/signup-requests")).payload.length, 0);

  const immediateStudent = await post("/api/students", {
    admission_no: "STU-QR-02", first_name: "Ira", last_name: "Immediate",
    email: "ira@features.test",
  });
  const immediateSignup = await request("/api/auth/signup", "POST", {
    role: "student", first_name: "Ira", last_name: "Immediate",
    email: "ira@features.test", admission_no: "STU-QR-02",
    password: "immediate-password-features",
  }, false);
  assert.equal(immediateSignup.response.status, 201);
  assert.equal(immediateSignup.payload.user.student_id, immediateStudent.id);
  assert.ok(immediateSignup.response.headers.get("set-cookie"));
  sessionCookie = immediateSignup.response.headers.get("set-cookie").split(";")[0];
  csrfToken = immediateSignup.payload.csrfToken;
  assert.equal((await request("/api/portal/profile")).response.status, 200);
  await signOut();
  await signIn(adminEmail, "admin", adminPassword);

  const unmatchedSignup = await request("/api/auth/signup", "POST", {
    role: "student", first_name: "Future", last_name: "Learner",
    email: "future@features.test", admission_no: "STU-NO-MATCH",
    password: "future-password-features",
  }, false);
  assert.equal(unmatchedSignup.response.status, 202);
  assert.equal((await request("/api/auth/login", "POST", {
    email: "future@features.test", role: "student", password: "future-password-features",
  }, false)).response.status, 403);
  const unmatchedPending = await request("/api/signup-requests");
  assert.equal(unmatchedPending.payload.length, 1);
  assert.equal(unmatchedPending.payload[0].profile_matched, false);
  await post(`/api/signup-requests/${unmatchedPending.payload[0].id}/reject`, {}, 200);

  const studentProfilesAfterActivation = await request("/api/students");
  assert.equal(studentProfilesAfterActivation.payload.length, 2);

  const start = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const end = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const event = await post("/api/events", {
    title: "College orientation", description: "New student welcome", location: "Main hall",
    starts_at: start, ends_at: end,
  });
  const itemOne = await post("/api/equipment/items", {
    name: "Laptop A", tag_code: "EQ-LAPTOP-1", category: "Technology",
  });
  const itemTwo = await post("/api/equipment/items", {
    name: "Projector B", tag_code: "EQ-PROJECTOR-2", category: "Audio visual",
  });
  const itemThree = await post("/api/equipment/items", {
    name: "Camera C", tag_code: "EQ-CAMERA-3", category: "Media",
  });
  const itemFour = await post("/api/equipment/items", {
    name: "Tablet D", tag_code: "EQ-TABLET-4", category: "Technology",
  });
  await signOut();

  const signedInStudent = await signIn(studentEmail, "student", studentPassword);
  assert.equal(signedInStudent.student_id, student.id);
  const events = await request("/api/events");
  assert.equal(events.payload[0].id, event.id);
  assert.equal((await request("/api/events", "POST", {
    title: "Unauthorized event", starts_at: start, ends_at: end,
  })).response.status, 403);
  const publicItems = await request("/api/equipment/items");
  assert.equal(publicItems.payload.length, 4);
  assert.equal(publicItems.payload[0].availability, "Available");
  assert.ok(!("tag_code" in publicItems.payload[0]));
  assert.ok(!("borrower_first_name" in publicItems.payload[0]));
  const firstRequest = await post("/api/equipment/requests", { item_id: itemOne.id });
  const secondRequest = await post("/api/equipment/requests", { item_id: itemTwo.id });
  const thirdRequest = await post("/api/equipment/requests", { item_id: itemThree.id });
  assert.equal((await request("/api/equipment/requests")).response.status, 403);
  await signOut();

  await signIn(teacherEmail, "teacher", teacherPassword);
  const officerRequests = await request("/api/equipment/requests");
  assert.equal(officerRequests.response.status, 200);
  assert.equal(officerRequests.payload.length, 3);
  assert.equal(officerRequests.payload[0].email, studentEmail);
  await post(`/api/equipment/requests/${firstRequest.id}/approve`, {}, 200);
  await post(`/api/equipment/requests/${secondRequest.id}/approve`, {}, 200);
  const maxLoanDenied = await request(`/api/equipment/requests/${thirdRequest.id}/approve`, "POST", {});
  assert.equal(maxLoanDenied.response.status, 409);

  const qr = await request(`/api/equipment/items/${itemOne.id}/qr`);
  assert.equal(qr.response.status, 200);
  assert.match(qr.payload.dataUrl, /^data:image\/png;base64,/);
  const checkoutWithoutId = await request(`/api/equipment/items/${itemOne.id}/checkout`, "POST", {
    loan_id: firstRequest.id, school_id_verified: false,
  });
  assert.equal(checkoutWithoutId.response.status, 400);
  const checkoutOne = await post(`/api/equipment/items/${itemOne.id}/checkout`, {
    loan_id: firstRequest.id, school_id_verified: true,
  }, 200);
  assert.ok(Math.abs(Date.parse(checkoutOne.due_at) - Date.now() - 24 * 60 * 60 * 1000) < 5000);
  await post(`/api/equipment/items/${itemTwo.id}/checkout`, {
    loan_id: secondRequest.id, school_id_verified: true,
  }, 200);
  const scannedItem = await request(`/api/equipment/items/by-tag/${encodeURIComponent("EQ-LAPTOP-1")}`);
  assert.equal(scannedItem.payload.loan_status, "Checked out");
  assert.equal(scannedItem.payload.borrower_email, studentEmail);

  const database = new DatabaseSync(databasePath);
  database.prepare("UPDATE equipment_loans SET due_at = ? WHERE id = ?")
    .run(new Date(Date.now() - 1000).toISOString(), firstRequest.id);
  database.close();
  const overdueItems = await request("/api/equipment/items");
  assert.equal(overdueItems.payload.find((item) => item.id === itemOne.id).overdue, 1);
  const returned = await post(`/api/equipment/items/${itemOne.id}/return`, {}, 200);
  assert.equal(returned.late_flag, true);
  assert.ok(Date.parse(returned.borrow_suspended_until) > Date.now() + 71 * 60 * 60 * 1000);
  await signOut();

  await signIn(studentEmail, "student", studentPassword);
  const studentLoans = await request("/api/equipment/loans");
  assert.equal(studentLoans.payload.loans.length, 3);
  assert.equal(studentLoans.payload.loans.find((loan) => loan.id === firstRequest.id).display_status, "Late flag");
  assert.ok(studentLoans.payload.borrow_suspended_until);
  const borrowingSuspended = await request("/api/equipment/requests", "POST", { item_id: itemFour.id });
  assert.equal(borrowingSuspended.response.status, 403);
  const privateItems = await request("/api/equipment/items");
  assert.ok(privateItems.payload.every((item) => !("borrower_email" in item) && !("borrower_first_name" in item)));
  assert.equal((await request(`/api/equipment/items/by-tag/${encodeURIComponent("EQ-LAPTOP-1")}`)).response.status, 403);
  await signOut();
});

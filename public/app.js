const pageContent = document.querySelector("#page-content");
const dialog = document.querySelector("#form-dialog");
const qrDialog = document.querySelector("#qr-dialog");
const form = document.querySelector("#record-form");
const formFields = document.querySelector("#form-fields");
const currentPageLabel = document.querySelector("#breadcrumb-current");
const toastRegion = document.querySelector("#toast-region");
const todayLabel = document.querySelector("#today-label");
const logoutButton = document.querySelector("#logout-button");

const pageTitles = {
  dashboard: "Dashboard",
  students: "Students",
  teachers: "Teachers",
  departments: "Departments",
  programs: "Programs",
  courses: "Courses",
  sections: "Course sections",
  roster: "My students",
  attendance: "Attendance",
  fees: "Fees",
  accounts: "Accounts",
  "my-courses": "My courses",
  "my-attendance": "My attendance",
  "my-fees": "My tuition",
  profile: "My profile",
  events: "School events",
  equipment: "Equipment borrowing",
  assistant: "School assistant",
};

const state = {
  page: "dashboard",
  search: "",
  attendanceDate: todayIso(),
  csrfToken: null,
  authEnabled: false,
  user: null,
  selectedSectionId: null,
};
let formHandler = null;

function todayIso() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function initials(first, last) {
  return `${String(first || "").charAt(0)}${String(last || "").charAt(0)}`.toUpperCase() || "?";
}

function displayDate(value) {
  if (!value) return "—";
  return new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" })
    .format(new Date(`${value}T00:00:00Z`));
}

function displayDateTime(value) {
  if (!value) return "—";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function localDateTimeInput(date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

function money(value) {
  return new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP", maximumFractionDigits: 2 })
    .format(Number(value || 0));
}

function iconSvg(name) {
  return `<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><use href="#icon-${name}"></use></svg>`;
}

function renderNavigation(user) {
  const navByRole = {
    admin: [
      ["dashboard", "Dashboard", "dashboard"],
      ["students", "Students", "students"],
      ["teachers", "Faculty", "teachers"],
      ["departments", "Departments", "classes"],
      ["programs", "Programs", "classes"],
      ["courses", "Courses", "teachers"],
      ["sections", "Sections", "classes"],
      ["attendance", "Attendance", "attendance"],
      ["fees", "Tuition", "fees"],
      ["events", "Events", "attendance"],
      ["equipment", "Equipment", "classes"],
      ["assistant", "Assistant", "sparkles"],
      ["accounts", "Accounts", "students"],
    ],
    teacher: [
      ["dashboard", "Dashboard", "dashboard"],
      ["sections", "My sections", "classes"],
      ["roster", "My students", "students"],
      ["attendance", "Attendance", "attendance"],
      ["profile", "My profile", "students"],
      ["events", "Events", "attendance"],
      ["equipment", "Equipment", "classes"],
      ["assistant", "Assistant", "sparkles"],
    ],
    student: [
      ["dashboard", "Dashboard", "dashboard"],
      ["my-courses", "My courses", "classes"],
      ["my-attendance", "My attendance", "attendance"],
      ["my-fees", "My tuition", "fees"],
      ["profile", "My profile", "students"],
      ["events", "Events", "attendance"],
      ["equipment", "Equipment", "classes"],
      ["assistant", "Assistant", "sparkles"],
    ],
  };
  const items = navByRole[user.role] || navByRole.admin;
  document.querySelector(".main-nav").innerHTML = items.map(([page, label, icon]) => `
    <button class="nav-item${state.page === page ? " active" : ""}" data-page="${page}">
      <span class="nav-icon">${iconSvg(icon)}</span>${label}
    </button>`).join("");
  const roleLabels = { admin: "Administrator", teacher: "Faculty", student: "Student" };
  document.querySelector("#profile-name").textContent = user.name || roleLabels[user.role] || "User";
  document.querySelector("#profile-role").textContent = user.email || roleLabels[user.role] || "";
  document.querySelector(".avatar").textContent = (roleLabels[user.role] || "U").slice(0, 2).toUpperCase();
  document.querySelector(".top-avatar").textContent = (roleLabels[user.role] || "U").slice(0, 2).toUpperCase();
}

async function api(url, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (state.csrfToken && !["GET", "HEAD"].includes(method)) {
    headers["X-CSRF-Token"] = state.csrfToken;
  }
  const response = await fetch(url, {
    ...options,
    headers,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || "Something went wrong. Please try again.");
  return payload;
}

function toast(message, error = false) {
  const item = document.createElement("div");
  item.className = `toast${error ? " error" : ""}`;
  item.textContent = message;
  toastRegion.append(item);
  window.setTimeout(() => item.remove(), 3500);
}

function isAdminLoginPath() {
  return window.location.pathname.replace(/\/+$/, "") === "/admin";
}

function showLogin(message = "", success = false) {
  const adminLogin = isAdminLoginPath();
  document.body.classList.add("auth-mode");
  pageContent.innerHTML = `
    <section class="auth-card">
      <div class="auth-brand"><span class="brand-mark">S</span><strong>SchoolDesk</strong></div>
      <span class="eyebrow">COLLEGE PORTAL</span>
      <h1>${adminLogin ? "Administrator sign in" : "Sign in to your school"}</h1>
      <p class="auth-description">${adminLogin
        ? "Use the administrator account configured for this college."
        : "Use the account type and college email assigned to you."}</p>
      <form id="login-form">
        ${adminLogin ? "" : `<div class="auth-field"><label class="auth-label" for="login-role">Account type</label>
          <select class="auth-input" id="login-role" name="role" required>
            <option value="teacher">Teacher</option>
            <option value="student">Student</option>
          </select>
        </div>`}
        <div class="auth-field"><label class="auth-label" for="login-email">College email</label>
          <input class="auth-input" id="login-email" name="email" type="email"
            autocomplete="username" maxlength="254" required>
        </div>
        <div class="auth-field"><label class="auth-label" for="login-password">Password</label>
          <input class="auth-input" id="login-password" name="password" type="password"
            autocomplete="current-password" maxlength="1024" required>
        </div>
        <p class="auth-error" id="login-error" role="alert" hidden></p>
        <button class="button button-primary auth-submit" id="login-submit" type="submit">Sign in</button>
      </form>
      ${adminLogin
        ? '<button class="auth-link" type="button" id="regular-login-open">Student or teacher? Sign in here</button>'
        : '<button class="auth-link" type="button" id="signup-open">Student or teacher? Create an account</button>'}
      <p class="auth-note">${adminLogin
        ? "Administrator access is limited to the configured administrator account."
        : "Access is limited to your assigned college account and role."}</p>
    </section>`;

  const loginForm = document.querySelector("#login-form");
  const emailInput = document.querySelector("#login-email");
  const roleInput = document.querySelector("#login-role");
  const passwordInput = document.querySelector("#login-password");
  const errorMessage = document.querySelector("#login-error");
  const submitButton = document.querySelector("#login-submit");
  if (message) {
    errorMessage.textContent = message;
    errorMessage.hidden = false;
    errorMessage.classList.toggle("auth-success", success);
  }
  emailInput.focus();
  if (adminLogin) {
    document.querySelector("#regular-login-open").addEventListener("click", () => {
      window.location.assign("/");
    });
  } else {
    document.querySelector("#signup-open").addEventListener("click", showSignup);
  }

  loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    errorMessage.hidden = true;
    submitButton.disabled = true;
    try {
      const session = await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({
          email: emailInput.value,
          password: passwordInput.value,
          role: adminLogin ? "admin" : roleInput.value,
        }),
      });
      state.authEnabled = true;
      state.csrfToken = session.csrfToken;
      state.user = session.user;
      renderNavigation(state.user);
      logoutButton.hidden = false;
      document.body.classList.remove("auth-mode");
      await render();
    } catch (error) {
      errorMessage.textContent = error.message;
      errorMessage.hidden = false;
      passwordInput.select();
    } finally {
      submitButton.disabled = false;
    }
  });
}

function showSignup(message = "") {
  document.body.classList.add("auth-mode");
  pageContent.innerHTML = `
    <section class="auth-card">
      <div class="auth-brand"><span class="brand-mark">S</span><strong>SchoolDesk</strong></div>
      <span class="eyebrow">COLLEGE PORTAL</span>
      <h1>Create an account</h1>
      <p class="auth-description">Enter your details exactly as they appear on your existing college profile.</p>
      <form id="signup-form">
        <div class="auth-field"><label class="auth-label" for="signup-role">Account type</label>
          <select class="auth-input" id="signup-role" name="role" required>
            <option value="student">Student</option>
            <option value="teacher">Teacher</option>
          </select>
        </div>
        <div class="auth-field"><label class="auth-label" for="signup-first-name">First name</label>
          <input class="auth-input" id="signup-first-name" name="first_name" maxlength="80" autocomplete="given-name" required>
        </div>
        <div class="auth-field"><label class="auth-label" for="signup-last-name">Last name</label>
          <input class="auth-input" id="signup-last-name" name="last_name" maxlength="80" autocomplete="family-name" required>
        </div>
        <div class="auth-field"><label class="auth-label" for="signup-email">College email</label>
          <input class="auth-input" id="signup-email" name="email" type="email" maxlength="254" autocomplete="email" required>
        </div>
        <div class="auth-field" id="signup-admission-field"><label class="auth-label" for="signup-admission">Student ID / admission number</label>
          <input class="auth-input" id="signup-admission" name="admission_no" maxlength="64" autocomplete="off" required>
        </div>
        <div class="auth-field"><label class="auth-label" for="signup-password">Password (at least 12 characters)</label>
          <input class="auth-input" id="signup-password" name="password" type="password" minlength="12" maxlength="1024" autocomplete="new-password" required>
        </div>
        <p class="auth-error" id="signup-error" role="alert" hidden></p>
        <button class="button button-primary auth-submit" id="signup-submit" type="submit">Create account</button>
      </form>
      <button class="auth-link" type="button" id="back-to-login">Back to sign in</button>
      <p class="auth-note">Matching signups activate immediately. If your details do not match an existing college profile, an administrator must review them.</p>
    </section>`;

  const signupForm = document.querySelector("#signup-form");
  const roleInput = document.querySelector("#signup-role");
  const admissionField = document.querySelector("#signup-admission-field");
  const admissionInput = document.querySelector("#signup-admission");
  const errorMessage = document.querySelector("#signup-error");
  const submitButton = document.querySelector("#signup-submit");
  const updateAdmissionField = () => {
    const isStudent = roleInput.value === "student";
    admissionField.hidden = !isStudent;
    admissionInput.required = isStudent;
  };
  roleInput.addEventListener("change", updateAdmissionField);
  updateAdmissionField();
  document.querySelector("#back-to-login").addEventListener("click", () => showLogin());
  document.querySelector("#signup-first-name").focus();

  signupForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    errorMessage.hidden = true;
    submitButton.disabled = true;
    const values = Object.fromEntries(new FormData(signupForm).entries());
    try {
      const result = await api("/api/auth/signup", { method: "POST", body: JSON.stringify(values) });
      if (result.user && result.csrfToken) {
        state.authEnabled = true;
        state.csrfToken = result.csrfToken;
        state.user = result.user;
        renderNavigation(state.user);
        logoutButton.hidden = false;
        document.body.classList.remove("auth-mode");
        await render();
      } else {
        showLogin(result.message, true);
      }
    } catch (error) {
      errorMessage.textContent = error.message;
      errorMessage.hidden = false;
    } finally {
      submitButton.disabled = false;
    }
  });
}

async function initialize() {
  try {
    const auth = await api("/api/auth/status");
    state.authEnabled = auth.enabled;
    state.csrfToken = auth.csrfToken || null;
    logoutButton.hidden = !auth.enabled;
    if (!auth.authenticated) {
      showLogin();
      return;
    }
    if (isAdminLoginPath() && auth.user.role !== "admin") {
      window.location.replace("/");
      return;
    }
    state.user = auth.user;
    renderNavigation(state.user);
    document.body.classList.remove("auth-mode");
    await render();
  } catch (error) {
    logoutButton.hidden = true;
    showLogin(`Could not connect to the school server: ${error.message}`);
  }
}

function emptyState(iconName, title, description, buttonLabel, action) {
  return `<div class="empty-state"><div class="empty-icon">${iconSvg(iconName)}</div>
    <strong>${title}</strong><p>${description}</p>
    ${buttonLabel ? `<button class="button button-primary button-small" data-action="${action}"><span class="plus">+</span>${buttonLabel}</button>` : ""}
  </div>`;
}

function pageHeading(title, description, buttonLabel, action) {
  return `<div class="page-heading"><div><span class="eyebrow">SCHOOL OVERVIEW</span>
    <h1>${title}</h1><p>${description}</p></div>
    ${buttonLabel ? `<button class="button button-primary" data-action="${action}"><span class="plus">+</span>${buttonLabel}</button>` : ""}
  </div>`;
}

function personCell(first, last, subtitle, index = 0) {
  return `<div class="primary-cell"><span class="mini-avatar tone-${index % 4}">${escapeHtml(initials(first, last))}</span>
    <span>${escapeHtml(`${first || ""} ${last || ""}`.trim())}<small class="secondary-cell">${escapeHtml(subtitle || "")}</small></span></div>`;
}

function statusBadge(status) {
  const className = String(status || "").toLowerCase();
  return `<span class="badge ${escapeHtml(className)}">${escapeHtml(status || "Unpaid")}</span>`;
}

function tableShell(headers, rows, empty) {
  if (!rows.length) return empty;
  return `<div class="table-wrap"><table><thead><tr>${headers.map((header) => `<th>${header}</th>`).join("")}</tr></thead>
    <tbody>${rows.join("")}</tbody></table></div>`;
}

function formatClass(row) {
  if (!row.class_name) return "Not assigned";
  return `${row.class_name}${row.section ? ` · ${row.section}` : ""}`;
}

async function render() {
  currentPageLabel.textContent = pageTitles[state.page];
  document.querySelectorAll(".nav-item").forEach((item) => {
    item.classList.toggle("active", item.dataset.page === state.page);
  });
  document.querySelector("#sidebar").classList.remove("open");
  pageContent.innerHTML = '<div class="loading">Loading your school workspace…</div>';

  try {
    if (state.page === "dashboard") {
      if (state.user.role === "teacher") return await renderTeacherDashboard();
      if (state.user.role === "student") return await renderStudentDashboard();
      return await renderDashboard();
    }
    if (state.page === "students") return await renderStudents();
    if (state.page === "teachers") return await renderTeachers();
    if (state.page === "departments") return await renderDepartments();
    if (state.page === "programs") return await renderPrograms();
    if (state.page === "courses") return await renderCourses();
    if (state.page === "sections" || state.page === "my-courses") return await renderSections();
    if (state.page === "roster") return await renderTeacherRoster();
    if (state.page === "attendance") return await renderAttendance();
    if (state.page === "fees" || state.page === "my-fees") return await renderFees();
    if (state.page === "my-attendance") return await renderStudentAttendance();
    if (state.page === "profile") return await renderPortalProfile();
    if (state.page === "events") return await renderEvents();
    if (state.page === "equipment") return await renderEquipment();
    if (state.page === "assistant") return renderAssistant();
    if (state.page === "accounts") return await renderAccounts();
  } catch (error) {
    pageContent.innerHTML = `<div class="panel">${emptyState("alert", "Couldn’t load this page", escapeHtml(error.message), "Try again", "refresh")}</div>`;
  }
}

async function renderDashboard() {
  const data = await api("/api/dashboard");
  const count = Number(data.students || 0);
  const attendancePercent = count ? Math.min(100, Math.round((Number(data.present_today) / count) * 100)) : 0;
  const recentRows = data.recent_students.map((student, index) => `<tr>
    <td>${personCell(student.first_name, student.last_name, student.admission_no, index)}</td>
    <td>${escapeHtml(student.program_name || "Program not assigned")}${student.year_level ? `<small class="secondary-cell">Year ${student.year_level}</small>` : ""}</td>
    <td>${statusBadge(student.status)}</td>
  </tr>`);

  pageContent.innerHTML = `
    ${pageHeading("College overview", "Here’s what’s happening across your college today.", "Add student", "add-student")}
    <div class="stats-grid">
      <article class="stat-card"><div class="stat-top"><span>Active students</span><span class="stat-icon">${iconSvg("students")}</span></div><strong class="stat-value">${data.students}</strong><div class="stat-foot">Enrolled students</div></article>
      <article class="stat-card"><div class="stat-top"><span>Faculty</span><span class="stat-icon green">${iconSvg("teachers")}</span></div><strong class="stat-value">${data.teachers}</strong><div class="stat-foot">Teaching staff</div></article>
      <article class="stat-card"><div class="stat-top"><span>Course sections</span><span class="stat-icon purple">${iconSvg("classes")}</span></div><strong class="stat-value">${data.sections}</strong><div class="stat-foot">${data.courses} courses offered</div></article>
      <article class="stat-card"><div class="stat-top"><span>Outstanding tuition</span><span class="stat-icon orange">${iconSvg("fees")}</span></div><strong class="stat-value">${money(data.outstanding_fees)}</strong><div class="stat-foot">Remaining invoice balance</div></article>
    </div>
    <div class="dashboard-grid">
      <section class="panel">
        <div class="panel-heading"><div><h2>Recently added students</h2><p>Your latest student records</p></div><button class="text-link" data-page="students">View all →</button></div>
        ${tableShell(["Student", "Program", "Status"], recentRows,
    emptyState("students", "No students yet", "Add your first student to start building your school directory.", "Add a student", "add-student"))}
      </section>
      <section class="panel">
        <div class="panel-heading"><div><h2>Today at a glance</h2><p>${displayDate(data.today)}</p></div></div>
        <div class="dashboard-summary">
          <span class="summary-label">Students marked present today</span>
          <div class="attendance-number">${data.present_today}<span class="muted"> / ${data.students}</span></div>
          <span class="attendance-caption">${attendancePercent}% of active students</span>
          <div class="progress-track"><div class="progress-fill" style="width:${attendancePercent}%"></div></div>
          <div class="summary-divider"></div>
          <span class="summary-label">Tuition balances to collect</span>
          <div class="fee-summary"><strong>${money(data.outstanding_fees)}</strong><span>outstanding</span></div>
          <button class="button button-secondary summary-action" data-page="attendance">Take attendance <span>→</span></button>
        </div>
      </section>
    </div>`;
}

async function renderTeacherDashboard() {
  const [summary, sections] = await Promise.all([
    api("/api/portal/summary"),
    api("/api/portal/sections"),
  ]);
  const rows = sections.slice(0, 6).map((section) => `<tr>
    <td><strong>${escapeHtml(section.course_code)} · ${escapeHtml(section.course_title)}</strong><small class="secondary-cell">${escapeHtml(section.section_code)} · ${escapeHtml(section.semester)} ${escapeHtml(section.academic_year)}</small></td>
    <td>${section.student_count}</td>
    <td>${escapeHtml(section.schedule || "Schedule not set")}</td>
  </tr>`);
  pageContent.innerHTML = `
    ${pageHeading(`Welcome, ${escapeHtml(summary.teacher?.first_name || "Faculty")}`, "Your assigned course sections and attendance at a glance.", null, null)}
    <div class="stats-grid">
      <article class="stat-card"><div class="stat-top"><span>My sections</span><span class="stat-icon purple">${iconSvg("classes")}</span></div><strong class="stat-value">${summary.sections}</strong><div class="stat-foot">Assigned this term</div></article>
      <article class="stat-card"><div class="stat-top"><span>My students</span><span class="stat-icon">${iconSvg("students")}</span></div><strong class="stat-value">${summary.students}</strong><div class="stat-foot">Across active enrollments</div></article>
      <article class="stat-card"><div class="stat-top"><span>Present today</span><span class="stat-icon green">${iconSvg("attendance")}</span></div><strong class="stat-value">${summary.present_today}</strong><div class="stat-foot">${displayDate(summary.today)}</div></article>
    </div>
    <section class="panel"><div class="panel-heading"><div><h2>My course sections</h2><p>Only sections assigned to your faculty account are shown.</p></div><button class="text-link" data-page="attendance">Take attendance →</button></div>
      ${tableShell(["Course", "Enrolled students", "Schedule"], rows, emptyState("classes", "No assigned sections yet", "Ask an administrator to assign you to a course section."))}
    </section>`;
}

async function renderStudentDashboard() {
  const [summary, sections] = await Promise.all([
    api("/api/portal/summary"),
    api("/api/portal/sections"),
  ]);
  const student = summary.student || {};
  const rows = sections.slice(0, 6).map((section) => `<tr>
    <td><strong>${escapeHtml(section.course_code)} · ${escapeHtml(section.course_title)}</strong><small class="secondary-cell">${escapeHtml(section.section_code)} · ${escapeHtml(section.semester)} ${escapeHtml(section.academic_year)}</small></td>
    <td>${escapeHtml(section.teacher_first_name ? `${section.teacher_first_name} ${section.teacher_last_name}` : "Not assigned")}</td>
    <td>${escapeHtml(section.schedule || "Schedule not set")}</td>
  </tr>`);
  const programDetails = [student.program_name, student.year_level ? `Year ${student.year_level}` : ""].filter(Boolean).join(" · ");
  pageContent.innerHTML = `
    ${pageHeading(`Welcome, ${escapeHtml(student.first_name || "Student")}`, escapeHtml(programDetails || student.admission_no || "Your college portal"), null, null)}
    <div class="stats-grid">
      <article class="stat-card"><div class="stat-top"><span>My courses</span><span class="stat-icon purple">${iconSvg("classes")}</span></div><strong class="stat-value">${summary.sections}</strong><div class="stat-foot">Currently enrolled sections</div></article>
      <article class="stat-card"><div class="stat-top"><span>Present today</span><span class="stat-icon green">${iconSvg("attendance")}</span></div><strong class="stat-value">${summary.present_today}</strong><div class="stat-foot">Attendance records</div></article>
      <article class="stat-card"><div class="stat-top"><span>Tuition balance</span><span class="stat-icon orange">${iconSvg("fees")}</span></div><strong class="stat-value">${money(summary.outstanding_fees)}</strong><div class="stat-foot">Outstanding balance</div></article>
    </div>
    <section class="panel"><div class="panel-heading"><div><h2>My enrolled courses</h2><p>Your personal course schedule</p></div><button class="text-link" data-page="my-courses">View all →</button></div>
      ${tableShell(["Course", "Instructor", "Schedule"], rows, emptyState("classes", "No course enrollments yet", "Your registered course sections will appear here."))}
    </section>`;
}

async function renderStudents() {
  const [students, programs] = await Promise.all([
    api(`/api/students?search=${encodeURIComponent(state.search)}`),
    api("/api/programs"),
  ]);
  const rows = students.map((student, index) => `<tr>
    <td>${personCell(student.first_name, student.last_name, student.admission_no, index)}</td>
    <td>${escapeHtml(student.program_name || "Not assigned")}${student.year_level ? `<small class="secondary-cell">Year ${student.year_level}</small>` : ""}</td>
    <td>${escapeHtml(student.email || "—")}</td>
    <td>${statusBadge(student.status)}</td>
    <td><div class="action-group"><button class="button button-secondary button-small" data-action="edit-student" data-id="${student.id}">Edit</button>
      <button class="button button-danger button-small" data-action="delete-student" data-id="${student.id}">Delete</button></div></td>
  </tr>`);
  const empty = state.search
    ? emptyState("search", "No matching students", "Try a different name, admission number or email.")
    : emptyState("students", "No students yet", "Add a student to start building your school directory.", "Add a student", "add-student");

  pageContent.innerHTML = `${pageHeading("Students", "Manage college profiles, programs and year levels.", "Add student", "add-student")}
    <section class="table-panel"><div class="table-toolbar"><label class="search-box"><span>${iconSvg("search")}</span>
      <input id="student-search" type="search" placeholder="Search students…" value="${escapeHtml(state.search)}" aria-label="Search students"></label>
      <span class="table-count">${students.length} ${students.length === 1 ? "student" : "students"}</span></div>
      ${tableShell(["Student", "Program", "College email", "Status", "Actions"], rows, empty)}
    </section>`;

  const search = document.querySelector("#student-search");
  search.addEventListener("input", () => {
    state.search = search.value;
    clearTimeout(search.timer);
    search.timer = setTimeout(renderStudents, 180);
  });
  bindStudentActions(students, programs);
}

function bindStudentActions(students, programs) {
  document.querySelectorAll('[data-action="edit-student"]').forEach((button) => {
    button.addEventListener("click", () => {
      const student = students.find((item) => item.id === Number(button.dataset.id));
      openStudentForm(programs, student);
    });
  });
  document.querySelectorAll('[data-action="delete-student"]').forEach((button) => {
    button.addEventListener("click", async () => {
      const student = students.find((item) => item.id === Number(button.dataset.id));
      if (!window.confirm(`Delete ${student.first_name} ${student.last_name}? Their attendance and fee records will also be removed.`)) return;
      try {
        await api(`/api/students/${student.id}`, { method: "DELETE" });
        toast("Student deleted.");
        await render();
      } catch (error) { toast(error.message, true); }
    });
  });
}

function openStudentForm(programs, student = null) {
  const programOptions = [{ value: "", label: "Not assigned" }, ...programs.map((item) => ({
    value: item.id,
    label: `${item.code} · ${item.name}`,
  }))];
  const yearOptions = [{ value: "", label: "Not set" }, ...Array.from({ length: 8 }, (_, index) => ({
    value: index + 1,
    label: `Year ${index + 1}`,
  }))];
  openForm(student ? "Edit student" : "Add student", [
    { name: "admission_no", label: "Admission number", required: true },
    { name: "first_name", label: "First name", required: true },
    { name: "last_name", label: "Last name", required: true },
    { name: "gender", label: "Gender", type: "select", options: ["Female", "Male", "Other", "Not specified"] },
    { name: "date_of_birth", label: "Date of birth", type: "date" },
    { name: "program_id", label: "Program", type: "select", options: programOptions },
    { name: "year_level", label: "Year level", type: "select", options: yearOptions },
    { name: "email", label: "Email", type: "email", full: true },
    { name: "status", label: "Status", type: "select", options: ["Active", "Inactive"] },
  ], student || { gender: "Not specified", status: "Active" }, async (values) => {
    await api(student ? `/api/students/${student.id}` : "/api/students", {
      method: student ? "PUT" : "POST",
      body: JSON.stringify(values),
    });
    toast(student ? "Student updated." : "Student added.");
    await render();
  });
}

async function renderTeachers() {
  const [teachers, departments] = await Promise.all([api("/api/teachers"), api("/api/departments")]);
  const rows = teachers.map((teacher, index) => `<tr>
    <td>${personCell(teacher.first_name, teacher.last_name, teacher.subject, index)}</td>
    <td>${escapeHtml(teacher.department_name || "Not assigned")}</td>
    <td>${escapeHtml(teacher.email || "—")}</td><td>${escapeHtml(teacher.phone || "—")}</td>
    <td><div class="action-group"><button class="button button-secondary button-small" data-action="edit-teacher" data-id="${teacher.id}">Edit</button>
      <button class="button button-danger button-small" data-action="delete-teacher" data-id="${teacher.id}">Delete</button></div></td>
  </tr>`);
  pageContent.innerHTML = `${pageHeading("Faculty", "Manage teaching staff and their department assignments.", "Add faculty", "add-teacher")}
    <section class="table-panel"><div class="table-toolbar"><span class="table-count">${teachers.length} ${teachers.length === 1 ? "teacher" : "teachers"}</span></div>
      ${tableShell(["Faculty member", "Department", "Email", "Phone", "Actions"], rows,
    emptyState("teachers", "No teachers yet", "Add teaching staff to assign them to classes.", "Add teacher", "add-teacher"))}
    </section>`;
  document.querySelectorAll('[data-action="edit-teacher"]').forEach((button) => {
    button.addEventListener("click", () => openTeacherForm(departments, teachers.find((item) => item.id === Number(button.dataset.id))));
  });
  document.querySelectorAll('[data-action="delete-teacher"]').forEach((button) => {
    button.addEventListener("click", async () => {
      const teacher = teachers.find((item) => item.id === Number(button.dataset.id));
      if (!window.confirm(`Delete ${teacher.first_name} ${teacher.last_name}? Their classes will remain but become unassigned.`)) return;
      try {
        await api(`/api/teachers/${teacher.id}`, { method: "DELETE" });
        toast("Teacher deleted.");
        await render();
      } catch (error) { toast(error.message, true); }
    });
  });
}

function openTeacherForm(departments, teacher = null) {
  const departmentOptions = [{ value: "", label: "Not assigned" }, ...departments.map((department) => ({
    value: department.id,
    label: `${department.code} · ${department.name}`,
  }))];
  openForm(teacher ? "Edit teacher" : "Add teacher", [
    { name: "first_name", label: "First name", required: true },
    { name: "last_name", label: "Last name", required: true },
    { name: "subject", label: "Specialization", required: true },
    { name: "email", label: "Email", type: "email" },
    { name: "phone", label: "Phone" },
    { name: "department_id", label: "Department", type: "select", options: departmentOptions, full: true },
  ], teacher || {}, async (values) => {
    await api(teacher ? `/api/teachers/${teacher.id}` : "/api/teachers", {
      method: teacher ? "PUT" : "POST",
      body: JSON.stringify(values),
    });
    toast(teacher ? "Teacher updated." : "Teacher added.");
    await render();
  });
}

async function renderDepartments() {
  const departments = await api("/api/departments");
  const rows = departments.map((department) => `<tr>
    <td><strong>${escapeHtml(department.name)}</strong><small class="secondary-cell">${escapeHtml(department.code)}</small></td>
    <td>${department.program_count}</td>
    <td><div class="action-group"><button class="button button-secondary button-small" data-action="edit-department" data-id="${department.id}">Edit</button>
      <button class="button button-danger button-small" data-action="delete-department" data-id="${department.id}">Delete</button></div></td>
  </tr>`);
  pageContent.innerHTML = `${pageHeading("Departments", "Organize academic departments and their programs.", "Add department", "add-department")}
    <section class="table-panel">${tableShell(["Department", "Programs", "Actions"], rows,
    emptyState("classes", "No departments yet", "Create departments before adding programs or courses.", "Add department", "add-department"))}</section>`;
  bindRecordActions("department", departments, "name", "/api/departments", openDepartmentForm);
}

function openDepartmentForm(department = null) {
  openForm(department ? "Edit department" : "Add department", [
    { name: "name", label: "Department name", required: true },
    { name: "code", label: "Department code", required: true },
  ], department || {}, async (values) => saveCollegeRecord("/api/departments", department, values, "Department"));
}

async function renderPrograms() {
  const [programs, departments] = await Promise.all([api("/api/programs"), api("/api/departments")]);
  const rows = programs.map((program) => `<tr>
    <td><strong>${escapeHtml(program.name)}</strong><small class="secondary-cell">${escapeHtml(program.code)}${program.degree ? ` · ${escapeHtml(program.degree)}` : ""}</small></td>
    <td>${escapeHtml(program.department_name)}</td><td>${program.student_count}</td>
    <td><div class="action-group"><button class="button button-secondary button-small" data-action="edit-program" data-id="${program.id}">Edit</button>
      <button class="button button-danger button-small" data-action="delete-program" data-id="${program.id}">Delete</button></div></td>
  </tr>`);
  pageContent.innerHTML = `${pageHeading("Programs", "Maintain college programs and their owning departments.", "Add program", "add-program")}
    <section class="table-panel">${tableShell(["Program", "Department", "Students", "Actions"], rows,
    emptyState("classes", "No programs yet", "Add a department before creating a college program.", "Add program", "add-program"))}</section>`;
  bindRecordActions("program", programs, "name", "/api/programs", (item) => openProgramForm(departments, item));
}

function openProgramForm(departments, program = null) {
  const departmentOptions = departments.map((department) => ({ value: department.id, label: `${department.code} · ${department.name}` }));
  openForm(program ? "Edit program" : "Add program", [
    { name: "department_id", label: "Department", type: "select", options: departmentOptions, required: true },
    { name: "name", label: "Program name", required: true },
    { name: "code", label: "Program code", required: true },
    { name: "degree", label: "Degree or credential", full: true },
  ], program || {}, async (values) => saveCollegeRecord("/api/programs", program, values, "Program"));
}

async function renderCourses() {
  const [courses, departments] = await Promise.all([api("/api/courses"), api("/api/departments")]);
  const rows = courses.map((course) => `<tr>
    <td><strong>${escapeHtml(course.code)} · ${escapeHtml(course.title)}</strong><small class="secondary-cell">${escapeHtml(course.description || "")}</small></td>
    <td>${escapeHtml(course.department_name)}</td><td>${course.units}</td>
    <td><div class="action-group"><button class="button button-secondary button-small" data-action="edit-course" data-id="${course.id}">Edit</button>
      <button class="button button-danger button-small" data-action="delete-course" data-id="${course.id}">Delete</button></div></td>
  </tr>`);
  pageContent.innerHTML = `${pageHeading("Courses", "Manage the academic course catalog.", "Add course", "add-course")}
    <section class="table-panel">${tableShell(["Course", "Department", "Units", "Actions"], rows,
    emptyState("classes", "No courses yet", "Add a department before creating a course.", "Add course", "add-course"))}</section>`;
  bindRecordActions("course", courses, "title", "/api/courses", (item) => openCourseForm(departments, item));
}

function openCourseForm(departments, course = null) {
  const departmentOptions = departments.map((department) => ({ value: department.id, label: `${department.code} · ${department.name}` }));
  openForm(course ? "Edit course" : "Add course", [
    { name: "department_id", label: "Department", type: "select", options: departmentOptions, required: true },
    { name: "code", label: "Course code", required: true },
    { name: "title", label: "Course title", required: true },
    { name: "units", label: "Units", type: "number", min: "0.5", step: "0.5", required: true },
    { name: "description", label: "Description", full: true },
  ], course || { units: 3 }, async (values) => saveCollegeRecord("/api/courses", course, values, "Course"));
}

async function renderSections() {
  const studentView = state.user.role === "student";
  const sectionUrl = studentView ? "/api/portal/sections" : "/api/sections";
  const sections = await api(sectionUrl);
  const rows = sections.map((section) => {
    const actions = studentView ? "" : state.user.role === "teacher"
      ? `<button class="button button-secondary button-small" data-action="section-roster" data-id="${section.id}">Roster</button>
         <button class="button button-secondary button-small" data-action="section-attendance" data-id="${section.id}">Attendance</button>`
      : `<button class="button button-secondary button-small" data-action="section-roster" data-id="${section.id}">Roster</button>
         <button class="button button-secondary button-small" data-action="enroll-section" data-id="${section.id}">Enroll</button>
         <button class="button button-secondary button-small" data-action="edit-section" data-id="${section.id}">Edit</button>
         <button class="button button-danger button-small" data-action="delete-section" data-id="${section.id}">Delete</button>`;
    return `<tr>
      <td><strong>${escapeHtml(section.course_code)} · ${escapeHtml(section.course_title)}</strong><small class="secondary-cell">${escapeHtml(section.section_code)} · ${escapeHtml(section.semester)} ${escapeHtml(section.academic_year)}</small></td>
      <td>${escapeHtml(section.teacher_first_name ? `${section.teacher_first_name} ${section.teacher_last_name}` : "Unassigned")}</td>
      <td>${section.student_count}${section.capacity ? ` / ${section.capacity}` : ""}</td>
      <td>${escapeHtml(section.schedule || "—")}${section.room ? `<small class="secondary-cell">${escapeHtml(section.room)}</small>` : ""}</td>
      ${studentView ? "" : `<td><div class="action-group">${actions}</div></td>`}
    </tr>`;
  });
  const title = studentView ? "My courses" : state.user.role === "teacher" ? "My sections" : "Course sections";
  const heading = studentView ? "Your currently enrolled courses and schedules." : state.user.role === "teacher"
    ? "Sections assigned to your faculty account." : "Create course sections and enroll students.";
  pageContent.innerHTML = `${pageHeading(title, heading, state.user.role === "admin" ? "Add section" : null, "add-section")}
    <section class="table-panel">${tableShell(["Course section", "Instructor", "Enrolled", "Schedule", ...(studentView ? [] : ["Actions"])], rows,
    emptyState("classes", "No course sections", studentView ? "Your active course enrollments will appear here." : "Create sections and assign instructors to make courses available."))}</section>`;
  if (state.user.role === "admin") {
    const [courses, teachers] = await Promise.all([api("/api/courses"), api("/api/teachers")]);
    document.querySelectorAll('[data-action="edit-section"]').forEach((button) => button.addEventListener("click", () => {
      openSectionForm(courses, teachers, sections.find((section) => section.id === Number(button.dataset.id)));
    }));
    document.querySelectorAll('[data-action="delete-section"]').forEach((button) => button.addEventListener("click", async () => {
      const section = sections.find((item) => item.id === Number(button.dataset.id));
      if (!window.confirm(`Delete section ${section.section_code}? Its enrollments and attendance will also be removed.`)) return;
      try {
        await api(`/api/sections/${section.id}`, { method: "DELETE" });
        toast("Section deleted.");
        await render();
      } catch (error) { toast(error.message, true); }
    }));
  }
}

function openSectionForm(courses, teachers, section = null) {
  const courseOptions = courses.map((course) => ({ value: course.id, label: `${course.code} · ${course.title}` }));
  const teacherOptions = [{ value: "", label: "Unassigned" }, ...teachers.map((teacher) => ({
    value: teacher.id, label: `${teacher.first_name} ${teacher.last_name}`,
  }))];
  const year = new Date().getFullYear();
  openForm(section ? "Edit course section" : "Add course section", [
    { name: "course_id", label: "Course", type: "select", options: courseOptions, required: true },
    { name: "teacher_id", label: "Instructor", type: "select", options: teacherOptions },
    { name: "section_code", label: "Section code", required: true },
    { name: "academic_year", label: "Academic year", required: true, placeholder: "e.g. 2026-2027" },
    { name: "semester", label: "Semester", type: "select", options: ["1st Semester", "2nd Semester", "Summer"], required: true },
    { name: "capacity", label: "Capacity", type: "number", min: "1" },
    { name: "room", label: "Room" },
    { name: "schedule", label: "Schedule", full: true, placeholder: "e.g. Mon/Wed 9:00 AM" },
  ], section || { academic_year: `${year}-${year + 1}`, semester: "1st Semester" }, async (values) => {
    await api(section ? `/api/sections/${section.id}` : "/api/sections", {
      method: section ? "PUT" : "POST", body: JSON.stringify(values),
    });
    toast(section ? "Section updated." : "Section created.");
    await render();
  });
}

async function renderTeacherRoster() {
  const sections = state.user.role === "admin" ? await api("/api/sections") : await api("/api/portal/sections");
  if (!sections.length) {
    pageContent.innerHTML = `${pageHeading("My students", "Students enrolled in your assigned sections.", null, null)}
      <section class="panel">${emptyState("students", "No sections available", "Ask an administrator to assign a section to your account.")}</section>`;
    return;
  }
  if (!sections.some((section) => section.id === Number(state.selectedSectionId))) state.selectedSectionId = sections[0].id;
  const selected = sections.find((section) => section.id === Number(state.selectedSectionId));
  const students = await api(`/api/sections/${selected.id}/students`);
  const rows = students.map((student, index) => `<tr>
    <td>${personCell(student.first_name, student.last_name, student.admission_no, index)}</td>
    <td>${escapeHtml(student.program_name || "Program not assigned")}${student.year_level ? `<small class="secondary-cell">Year ${student.year_level}</small>` : ""}</td>
    <td>${escapeHtml(student.email || "—")}</td><td>${statusBadge(student.enrollment_status)}</td>
  </tr>`);
  pageContent.innerHTML = `${pageHeading("My students", "View rosters for your assigned course sections.", null, null)}
    <section class="table-panel"><div class="table-toolbar"><select class="select-input" id="roster-section" aria-label="Course section">
      ${sections.map((section) => `<option value="${section.id}" ${section.id === selected.id ? "selected" : ""}>${escapeHtml(section.course_code)} · ${escapeHtml(section.section_code)} · ${escapeHtml(section.semester)}</option>`).join("")}
    </select><span class="table-count">${students.length} enrolled</span></div>
    ${tableShell(["Student", "Program", "Email", "Enrollment"], rows, emptyState("students", "No enrolled students", "Enroll students in this section from the administrator account."))}</section>`;
  document.querySelector("#roster-section").addEventListener("change", (event) => {
    state.selectedSectionId = Number(event.target.value);
    render();
  });
}

function bindRecordActions(kind, records, nameKey, endpoint, openEditor) {
  document.querySelectorAll(`[data-action="edit-${kind}"]`).forEach((button) => button.addEventListener("click", () => {
    openEditor(records.find((item) => item.id === Number(button.dataset.id)));
  }));
  document.querySelectorAll(`[data-action="delete-${kind}"]`).forEach((button) => button.addEventListener("click", async () => {
    const record = records.find((item) => item.id === Number(button.dataset.id));
    if (!window.confirm(`Delete ${record[nameKey]}?`)) return;
    try {
      await api(`${endpoint}/${record.id}`, { method: "DELETE" });
      toast(`${kind[0].toUpperCase()}${kind.slice(1)} deleted.`);
      await render();
    } catch (error) { toast(error.message, true); }
  }));
}

async function saveCollegeRecord(endpoint, record, values, label) {
  await api(record ? `${endpoint}/${record.id}` : endpoint, {
    method: record ? "PUT" : "POST",
    body: JSON.stringify(values),
  });
  toast(`${label} ${record ? "updated" : "added"}.`);
  await render();
}

async function renderAttendance() {
  const sections = await api("/api/sections");
  if (!sections.length) {
    pageContent.innerHTML = `${pageHeading("Attendance", "Record attendance for your assigned course sections.", null, null)}
      <section class="panel">${emptyState("attendance", "No sections available", "Create a course section and enroll students before recording attendance.")}</section>`;
    return;
  }
  if (!sections.some((section) => section.id === Number(state.selectedSectionId))) state.selectedSectionId = sections[0].id;
  const section = sections.find((item) => item.id === Number(state.selectedSectionId));
  const records = await api(`/api/sections/${section.id}/attendance?date=${encodeURIComponent(state.attendanceDate)}`);
  const rows = records.map((record) => `<tr>
    <td>${personCell(record.first_name, record.last_name, record.admission_no)}</td>
    <td><select class="select-input attendance-select" data-student-id="${record.student_id}" aria-label="Attendance status for ${escapeHtml(record.first_name)} ${escapeHtml(record.last_name)}">
      ${["Present", "Absent", "Late"].map((status) => `<option value="${status}" ${record.status === status ? "selected" : ""}>${status}</option>`).join("")}
    </select></td>
  </tr>`);
  pageContent.innerHTML = `${pageHeading("Course attendance", "Record attendance for enrolled students in a section you can access.", null, null)}
    <section class="table-panel"><div class="table-toolbar">
      <div class="attendance-controls"><select class="select-input" id="attendance-section" aria-label="Course section">
        ${sections.map((item) => `<option value="${item.id}" ${item.id === section.id ? "selected" : ""}>${escapeHtml(item.course_code)} · ${escapeHtml(item.section_code)} · ${escapeHtml(item.semester)}</option>`).join("")}
      </select><input class="date-input" id="attendance-date" type="date" value="${escapeHtml(state.attendanceDate)}" aria-label="Attendance date">
      <span class="table-count">${records.length} enrolled ${records.length === 1 ? "student" : "students"}</span></div>
      <button class="button button-primary" data-action="save-section-attendance">Save attendance</button>
    </div>${tableShell(["Student", "Mark attendance"], rows,
    emptyState("attendance", "No enrolled students", "Enroll active students in this course section before taking attendance."))}</section>`;
  document.querySelector("#attendance-section").addEventListener("change", (event) => {
    state.selectedSectionId = Number(event.target.value);
    render();
  });
  document.querySelector("#attendance-date").addEventListener("change", (event) => {
    state.attendanceDate = event.target.value || todayIso();
    render();
  });
  const saveButton = document.querySelector('[data-action="save-section-attendance"]');
  if (saveButton) saveButton.addEventListener("click", async () => {
    const attendanceRecords = [...document.querySelectorAll(".attendance-select")].map((select) => ({
      student_id: Number(select.dataset.studentId),
      status: select.value,
    }));
    saveButton.disabled = true;
    try {
      const result = await api(`/api/sections/${section.id}/attendance`, {
        method: "POST",
        body: JSON.stringify({ date: state.attendanceDate, records: attendanceRecords }),
      });
      toast(`Attendance saved for ${result.saved} students.`);
    } catch (error) {
      toast(error.message, true);
    } finally {
      saveButton.disabled = false;
    }
  });
}

async function renderStudentAttendance() {
  const records = await api("/api/portal/attendance");
  const rows = records.map((record) => `<tr>
    <td>${displayDate(record.attendance_date)}</td>
    <td>${escapeHtml(record.course_code)} · ${escapeHtml(record.course_title)}</td>
    <td>${escapeHtml(record.section_code)} · ${escapeHtml(record.semester)}</td>
    <td>${statusBadge(record.status)}</td>
  </tr>`);
  pageContent.innerHTML = `${pageHeading("My attendance", "Review attendance recorded for your enrolled courses.", null, null)}
    <section class="table-panel">${tableShell(["Date", "Course", "Section", "Status"], rows,
    emptyState("attendance", "No attendance records", "Attendance recorded for your enrolled courses will appear here."))}</section>`;
}

async function renderPortalProfile() {
  const profile = await api("/api/portal/profile");
  const studentFields = [
    ["Admission number", profile.admission_no],
    ["Name", `${profile.first_name} ${profile.last_name}`],
    ["Email", profile.email],
    ["Program", profile.program_name],
    ["Department", profile.department_name],
    ["Year level", profile.year_level ? `Year ${profile.year_level}` : null],
    ["Gender", profile.gender],
    ["Date of birth", profile.date_of_birth ? displayDate(profile.date_of_birth) : null],
    ["Status", profile.status],
  ];
  const teacherFields = [
    ["Name", `${profile.first_name} ${profile.last_name}`],
    ["Email", profile.email],
    ["Department", profile.department_name],
    ["Specialization", profile.subject],
    ["Phone", profile.phone],
  ];
  const fields = state.user.role === "student" ? studentFields : teacherFields;
  const name = `${profile.first_name} ${profile.last_name}`.trim();
  pageContent.innerHTML = `${pageHeading("My profile", "Your college profile information linked to this account.", null, null)}
    <section class="panel profile-panel"><div class="panel-heading"><div><h2>${escapeHtml(name)}</h2><p>${escapeHtml(state.user.email)}</p></div></div>
      <dl class="profile-details">${fields.filter(([, value]) => value).map(([label, value]) => `
        <div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join("")}</dl>
    </section>`;
}

async function renderFees() {
  const studentView = state.user.role === "student";
  const fees = await api(studentView ? "/api/portal/fees" : "/api/fees");
  const students = studentView ? [] : await api("/api/students");
  const rows = fees.map((fee) => studentView ? `<tr>
    <td>${escapeHtml(fee.term)}</td><td>${displayDate(fee.due_date)}</td>
    <td class="money">${money(fee.amount_due)}</td><td>${money(fee.amount_paid)}</td>
    <td class="money">${money(fee.balance)}</td><td>${statusBadge(fee.status)}</td>
  </tr>` : `<tr>
    <td>${personCell(fee.first_name, fee.last_name, fee.admission_no)}</td><td>${escapeHtml(fee.term)}</td>
    <td>${displayDate(fee.due_date)}</td><td class="money">${money(fee.amount_due)}</td>
    <td>${money(fee.amount_paid)}</td><td class="money">${money(fee.balance)}</td><td>${statusBadge(fee.status)}</td>
    <td>${Number(fee.balance) > 0 ? `<button class="button button-secondary button-small" data-action="record-payment" data-id="${fee.id}" data-balance="${fee.balance}">Record payment</button>` : '<span class="muted">—</span>'}</td>
  </tr>`);
  pageContent.innerHTML = studentView
    ? `${pageHeading("My tuition", "Review your tuition invoices, payments and remaining balance.", null, null)}
      <section class="table-panel">${tableShell(["Term", "Due date", "Amount due", "Paid", "Balance", "Status"], rows,
      emptyState("fees", "No tuition invoices", "Your tuition invoices will appear here when they are issued."))}</section>`
    : `${pageHeading("Tuition and payments", "Create invoices and keep track of student balances.", "Create invoice", "add-fee")}
      <section class="table-panel"><div class="table-toolbar"><span class="table-count">${fees.length} ${fees.length === 1 ? "invoice" : "invoices"}</span></div>
        ${tableShell(["Student", "Term", "Due date", "Amount due", "Paid", "Balance", "Status", "Actions"], rows,
      emptyState("fees", "No tuition invoices yet", "Create an invoice to start tracking student fee balances.", "Create invoice", "add-fee"))}
      </section>`;
  document.querySelectorAll('[data-action="record-payment"]').forEach((button) => {
    button.addEventListener("click", () => {
      const balance = Number(button.dataset.balance);
      openForm("Record a payment", [
        { name: "amount", label: `Payment amount (balance ${money(balance)})`, type: "number", min: "0.01", max: balance, step: "0.01", required: true, full: true },
      ], {}, async (values) => {
        await api(`/api/fees/${button.dataset.id}/payments`, { method: "POST", body: JSON.stringify(values) });
        toast("Payment recorded.");
        await render();
      });
    });
  });
  document.querySelectorAll('[data-action="add-fee"]').forEach((button) => {
    button.addEventListener("click", () => {
      if (!students.length) {
        toast("Add a student before creating a fee invoice.", true);
        return;
      }
      openForm("Create fee invoice", [
        {
          name: "student_id", label: "Student", type: "select", required: true, options: students.map((student) => ({
            value: student.id, label: `${student.first_name} ${student.last_name} · ${student.admission_no}`,
          }))
        },
        { name: "term", label: "Term", required: true, placeholder: "e.g. Term 1 — 2026" },
        { name: "amount_due", label: "Amount due", type: "number", min: "0.01", step: "0.01", required: true },
        { name: "due_date", label: "Due date", type: "date", required: true },
      ], { due_date: todayIso() }, async (values) => {
        await api("/api/fees", { method: "POST", body: JSON.stringify(values) });
        toast("Fee invoice created.");
        await render();
      });
    });
  });
}

async function renderEvents() {
  const events = await api("/api/events");
  const admin = state.user.role === "admin";
  const rows = events.map((item) => `<tr>
    <td><strong>${escapeHtml(item.title)}</strong><small class="secondary-cell">${escapeHtml(item.description || "")}</small></td>
    <td>${displayDateTime(item.starts_at)}<small class="secondary-cell">Until ${displayDateTime(item.ends_at)}</small></td>
    <td>${escapeHtml(item.location || "Location to be announced")}</td>
    ${admin ? `<td><div class="action-group">
      <button class="button button-secondary button-small" data-action="edit-event" data-id="${item.id}">Edit</button>
      <button class="button button-danger button-small" data-action="delete-event" data-id="${item.id}">Delete</button>
    </div></td>` : ""}
  </tr>`);
  pageContent.innerHTML = `${pageHeading("School events", admin ? "Publish and manage events for your college community." : "Upcoming college events and important dates.", admin ? "Add event" : null, "add-event")}
    <section class="table-panel">${tableShell(["Event", "Date and time", "Location", ...(admin ? ["Actions"] : [])], rows,
      emptyState("attendance", "No school events", admin ? "Add an event to share it with students and faculty." : "New events will appear here when the college publishes them.", admin ? "Add event" : null, "add-event"))}</section>`;
  document.querySelectorAll('[data-action="edit-event"]').forEach((button) => button.addEventListener("click", () => {
    openEventForm(events.find((item) => item.id === Number(button.dataset.id)));
  }));
  document.querySelectorAll('[data-action="delete-event"]').forEach((button) => button.addEventListener("click", async () => {
    const item = events.find((entry) => entry.id === Number(button.dataset.id));
    if (!window.confirm(`Delete the event “${item.title}”?`)) return;
    try {
      await api(`/api/events/${item.id}`, { method: "DELETE" });
      toast("Event deleted.");
      await render();
    } catch (error) { toast(error.message, true); }
  }));
}

function openEventForm(item = null) {
  const start = item ? localDateTimeInput(new Date(item.starts_at)) : localDateTimeInput(new Date(Date.now() + 60 * 60 * 1000));
  const end = item ? localDateTimeInput(new Date(item.ends_at)) : localDateTimeInput(new Date(Date.now() + 2 * 60 * 60 * 1000));
  openForm(item ? "Edit school event" : "Add school event", [
    { name: "title", label: "Event title", required: true, full: true },
    { name: "starts_at", label: "Starts", type: "datetime-local", required: true },
    { name: "ends_at", label: "Ends", type: "datetime-local", required: true },
    { name: "location", label: "Location", full: true },
    { name: "description", label: "Description", full: true },
  ], item ? { ...item, starts_at: start, ends_at: end } : { starts_at: start, ends_at: end }, async (values) => {
    await api(item ? `/api/events/${item.id}` : "/api/events", {
      method: item ? "PUT" : "POST",
      body: JSON.stringify(values),
    });
    toast(item ? "Event updated." : "Event published.");
    await render();
  });
}

async function renderEquipment() {
  const officer = ["admin", "teacher"].includes(state.user.role);
  const [items, loanData, requests] = await Promise.all([
    api("/api/equipment/items"),
    api("/api/equipment/loans"),
    officer ? api("/api/equipment/requests") : Promise.resolve([]),
  ]);
  const activeLoans = loanData.loans.filter((loan) => ["Approved", "Checked out"].includes(loan.status)).length;
  const suspended = loanData.borrow_suspended_until && new Date(loanData.borrow_suspended_until) > new Date();
  const itemRows = items.map((item) => {
    const status = item.is_active === 0 ? "Inactive" : item.availability;
    const actions = officer
      ? `<div class="action-group">
          <button class="button button-secondary button-small" data-action="show-item-qr" data-id="${item.id}">QR code</button>
          ${state.user.role === "admin" ? `<button class="button button-secondary button-small" data-action="edit-equipment" data-id="${item.id}">Edit</button>
            <button class="button button-${item.is_active ? "danger" : "secondary"} button-small" data-action="toggle-equipment" data-id="${item.id}" data-active="${item.is_active ? "true" : "false"}">${item.is_active ? "Deactivate" : "Activate"}</button>` : ""}
        </div>`
      : item.availability === "Available" && !suspended && activeLoans < 2
        ? `<button class="button button-primary button-small" data-action="request-equipment" data-id="${item.id}">Request</button>`
        : '<span class="muted">—</span>';
    return `<tr>
      <td><strong>${escapeHtml(item.name)}</strong><small class="secondary-cell">${escapeHtml(item.category || "General")}${item.description ? ` · ${escapeHtml(item.description)}` : ""}</small></td>
      ${officer ? `<td>${escapeHtml(item.tag_code)}</td>` : ""}
      <td>${statusBadge(status)}</td>
      ${officer ? `<td>${item.borrower_first_name ? `${escapeHtml(`${item.borrower_first_name} ${item.borrower_last_name}`)}<small class="secondary-cell">${escapeHtml(item.borrower_email || "")}</small>` : "—"}</td>
        <td>${item.due_at ? displayDateTime(item.due_at) : "—"}${item.overdue ? '<small class="secondary-cell overdue-text">Overdue</small>' : ""}</td>` : ""}
      <td>${actions}</td>
    </tr>`;
  });
  const loanRows = loanData.loans.map((loan) => `<tr>
    <td><strong>${escapeHtml(loan.item_name)}</strong><small class="secondary-cell">${escapeHtml(loan.tag_code)}</small></td>
    ${officer ? `<td>${escapeHtml(`${loan.borrower_first_name} ${loan.borrower_last_name}`)}<small class="secondary-cell">${escapeHtml(loan.borrower_email || "—")} · ${escapeHtml(loan.admission_no || "")}</small></td>` : ""}
    <td>${statusBadge(loan.display_status)}</td>
    <td>${loan.due_at ? displayDateTime(loan.due_at) : "—"}</td>
    <td>${loan.late_flag ? '<span class="badge late">Late flag</span>' : "—"}</td>
  </tr>`);
  const requestRows = requests.map((request) => `<tr>
    <td>${personCell(request.first_name, request.last_name, request.admission_no)}</td>
    <td>${escapeHtml(request.email)}</td><td>${escapeHtml(request.item_name)} · ${escapeHtml(request.tag_code)}</td>
    <td>${displayDateTime(request.requested_at)}</td>
    <td><div class="action-group">
      <button class="button button-primary button-small" data-action="approve-equipment-request" data-id="${request.id}">Approve</button>
      <button class="button button-danger button-small" data-action="reject-equipment-request" data-id="${request.id}">Reject</button>
    </div></td>
  </tr>`);
  const activeMessage = suspended
    ? `<div class="alert-card">Borrowing is suspended until ${displayDateTime(loanData.borrow_suspended_until)} because of a late return.</div>`
    : state.user.role === "student" && activeLoans >= 2
      ? '<div class="alert-card">You already have the maximum of two active equipment items.</div>'
      : "";
  pageContent.innerHTML = `${pageHeading("Equipment borrowing", officer ? "Inventory, loan approvals, pickup verification, and returns." : "Request available equipment and track your own loans.", state.user.role === "admin" ? "Add item" : null, "add-equipment")}
    ${activeMessage}
    ${officer ? `<div class="action-group equipment-toolbar">
      <button class="button button-secondary" data-action="scan-equipment">Scan equipment QR for pickup or return</button>
      ${state.user.role === "admin" ? "" : '<span class="table-count">Faculty accounts act as equipment officers.</span>'}
    </div>` : ""}
    <section class="table-panel equipment-panel"><div class="panel-heading"><div><h2>${officer ? "Inventory" : "Available inventory"}</h2><p>${officer ? "Only administrators and faculty officers can see borrower identities." : "Borrower names and contact details are private to equipment officers."}</p></div></div>
      ${tableShell(["Equipment", ...(officer ? ["Tag"] : []), "Availability", ...(officer ? ["Current borrower", "Due"] : []), "Action"], itemRows,
        emptyState("classes", "No equipment listed", "The college has not added equipment inventory yet."))}</section>
    ${officer ? `<section class="table-panel equipment-panel"><div class="panel-heading"><div><h2>Borrow requests</h2><p>Approving reserves the item; the 24-hour loan begins at pickup.</p></div><span class="table-count">${requests.length} pending</span></div>
      ${tableShell(["Student", "Contact", "Item", "Requested", "Review"], requestRows,
        emptyState("students", "No pending requests", "Student equipment requests will appear here."))}</section>` : ""}
    <section class="table-panel equipment-panel"><div class="panel-heading"><div><h2>${officer ? "Loan history" : "My requests and loans"}</h2><p>${officer ? "Overdue loans are flagged; late returns suspend borrowing for three days." : "Only your own requests and borrowing history are shown."}</p></div></div>
      ${tableShell(["Item", ...(officer ? ["Borrower"] : []), "Status", "Due", "Late flag"], loanRows,
        emptyState("classes", "No equipment loans", "Requests and loans will appear here."))}</section>`;

  document.querySelectorAll('[data-action="request-equipment"]').forEach((button) => button.addEventListener("click", async () => {
    try {
      await api("/api/equipment/requests", { method: "POST", body: JSON.stringify({ item_id: Number(button.dataset.id) }) });
      toast("Equipment request submitted for approval.");
      await render();
    } catch (error) { toast(error.message, true); }
  }));
  document.querySelectorAll('[data-action="approve-equipment-request"], [data-action="reject-equipment-request"]').forEach((button) => button.addEventListener("click", async () => {
    const decision = button.dataset.action === "approve-equipment-request" ? "approve" : "reject";
    try {
      await api(`/api/equipment/requests/${button.dataset.id}/${decision}`, { method: "POST", body: {} });
      toast(decision === "approve" ? "Request approved; the item is reserved until pickup." : "Request rejected.");
      await render();
    } catch (error) { toast(error.message, true); }
  }));
  document.querySelectorAll('[data-action="show-item-qr"]').forEach((button) => button.addEventListener("click", () => {
    showEquipmentQr(Number(button.dataset.id)).catch((error) => toast(error.message, true));
  }));
  document.querySelectorAll('[data-action="edit-equipment"]').forEach((button) => button.addEventListener("click", () => {
    openEquipmentForm(items.find((item) => item.id === Number(button.dataset.id)));
  }));
  document.querySelectorAll('[data-action="toggle-equipment"]').forEach((button) => button.addEventListener("click", async () => {
    try {
      await api(`/api/equipment/items/${button.dataset.id}/status`, {
        method: "POST", body: JSON.stringify({ is_active: button.dataset.active !== "true" }),
      });
      toast(button.dataset.active === "true" ? "Item deactivated." : "Item activated.");
      await render();
    } catch (error) { toast(error.message, true); }
  }));
  document.querySelectorAll('[data-action="scan-equipment"]').forEach((button) => button.addEventListener("click", showEquipmentScanner));
}

function openEquipmentForm(item = null) {
  openForm(item ? "Edit equipment" : "Add equipment", [
    { name: "name", label: "Item name", required: true },
    { name: "tag_code", label: "Unique QR tag", required: true, placeholder: "e.g. EQ-0001" },
    { name: "category", label: "Category" },
    { name: "description", label: "Description", full: true },
  ], item || {}, async (values) => {
    await api(item ? `/api/equipment/items/${item.id}` : "/api/equipment/items", {
      method: item ? "PUT" : "POST", body: JSON.stringify(values),
    });
    toast(item ? "Equipment updated." : "Equipment added.");
    await render();
  });
}

async function showEquipmentQr(itemId) {
  const result = await api(`/api/equipment/items/${itemId}/qr`);
  stopQrScanner();
  document.querySelector("#qr-dialog-title").textContent = "Equipment QR label";
  document.querySelector("#qr-display").hidden = false;
  document.querySelector("#qr-scanner").hidden = true;
  const image = document.querySelector("#equipment-qr-image");
  image.src = result.dataUrl;
  document.querySelector("#equipment-qr-tag").textContent = result.tag_code;
  const download = document.querySelector("#equipment-qr-download");
  download.href = result.dataUrl;
  download.download = `${result.tag_code}.png`;
  qrDialog.showModal();
}

function showEquipmentScanner() {
  stopQrScanner();
  document.querySelector("#qr-dialog-title").textContent = "Scan equipment";
  document.querySelector("#qr-display").hidden = true;
  document.querySelector("#qr-scanner").hidden = false;
  document.querySelector("#qr-item-details").replaceChildren();
  document.querySelector("#qr-tag-input").value = "";
  document.querySelector("#qr-scan-status").textContent = "Scan an equipment label or enter its tag.";
  qrDialog.showModal();
}

let qrCameraStream = null;
let qrScanning = false;

function stopQrScanner() {
  qrScanning = false;
  if (qrCameraStream) {
    qrCameraStream.getTracks().forEach((track) => track.stop());
    qrCameraStream = null;
  }
  const video = document.querySelector("#qr-video");
  if (video) video.srcObject = null;
}

async function startQrScanner() {
  if (!window.BarcodeDetector) {
    document.querySelector("#qr-scan-status").textContent = "Camera QR scanning is not supported in this browser. Enter the equipment tag below.";
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    document.querySelector("#qr-scan-status").textContent = "Camera access is unavailable. Enter the equipment tag below.";
    return;
  }
  try {
    qrCameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    const video = document.querySelector("#qr-video");
    video.srcObject = qrCameraStream;
    await video.play();
    const detector = new window.BarcodeDetector({ formats: ["qr_code"] });
    qrScanning = true;
    document.querySelector("#qr-scan-status").textContent = "Point the camera at an equipment QR label.";
    const scan = async () => {
      if (!qrScanning) return;
      try {
        const codes = await detector.detect(video);
        if (codes.length) {
          qrScanning = false;
          stopQrScanner();
          document.querySelector("#qr-tag-input").value = codes[0].rawValue;
          await lookupEquipmentTag(codes[0].rawValue);
          return;
        }
      } catch (error) {
        stopQrScanner();
        document.querySelector("#qr-scan-status").textContent = `QR scan failed: ${error.message}`;
        return;
      }
      window.setTimeout(scan, 250);
    };
    scan();
  } catch (error) {
    stopQrScanner();
    document.querySelector("#qr-scan-status").textContent = `Could not start camera: ${error.message}`;
  }
}

async function lookupEquipmentTag(rawValue) {
  const prefix = "SCHOOL-EQUIPMENT:";
  const tagCode = String(rawValue || "").trim().startsWith(prefix)
    ? String(rawValue).trim().slice(prefix.length)
    : String(rawValue || "").trim();
  const item = await api(`/api/equipment/items/by-tag/${encodeURIComponent(tagCode)}`);
  const details = document.querySelector("#qr-item-details");
  const status = item.loan_status === "Checked out" && item.overdue ? "Overdue" : item.loan_status || "Available";
  details.innerHTML = `<article class="qr-item-card">
    <strong>${escapeHtml(item.name)} · ${escapeHtml(item.tag_code)}</strong>
    <p>${escapeHtml(item.category || "General")} · ${statusBadge(status)}</p>
    ${item.borrower_first_name ? `<p>Borrower: ${escapeHtml(`${item.borrower_first_name} ${item.borrower_last_name}`)} · ${escapeHtml(item.admission_no || "")}<br>${escapeHtml(item.borrower_email || "")}</p>` : ""}
    ${item.due_at ? `<p>Due: ${displayDateTime(item.due_at)}</p>` : ""}
    ${item.loan_status === "Approved" ? `<label class="school-id-check"><input id="school-id-verified" type="checkbox"> I verified the borrower's valid school ID at pickup.</label>
      <button class="button button-primary" type="button" id="qr-checkout" data-loan-id="${item.loan_id}">Check out · 24 hours</button>` : ""}
    ${item.loan_status === "Checked out" ? '<button class="button button-primary" type="button" id="qr-return">Check in returned item</button>' : ""}
    ${!item.loan_status ? '<p>No approved pickup or active loan is linked to this item.</p>' : ""}
  </article>`;
  document.querySelector("#qr-scan-status").textContent = "Equipment item found.";
  document.querySelector("#qr-checkout")?.addEventListener("click", async (event) => {
    const verified = document.querySelector("#school-id-verified").checked;
    try {
      const result = await api(`/api/equipment/items/${item.id}/checkout`, {
        method: "POST",
        body: JSON.stringify({ loan_id: Number(event.currentTarget.dataset.loanId), school_id_verified: verified }),
      });
      toast(`Checked out. Return by ${displayDateTime(result.due_at)}.`);
      await render();
      await lookupEquipmentTag(item.tag_code);
    } catch (error) { toast(error.message, true); }
  });
  document.querySelector("#qr-return")?.addEventListener("click", async () => {
    try {
      const result = await api(`/api/equipment/items/${item.id}/return`, { method: "POST", body: {} });
      toast(result.late_flag ? "Returned late. A 3-day borrowing suspension is now active." : "Item checked in.");
      await render();
      await lookupEquipmentTag(item.tag_code);
    } catch (error) { toast(error.message, true); }
  });
}

function renderAssistant() {
  pageContent.innerHTML = `${pageHeading("School assistant", "A quick guide for college portal tasks, events, and equipment rules.", null, null)}
    <section class="assistant-panel">
      <div class="assistant-messages" id="assistant-messages" aria-live="polite">
        <div class="assistant-message assistant-reply">Hello! I can help you find portal features and explain school event and equipment procedures. I never access private student records.</div>
      </div>
      <div class="assistant-prompts">
        <button class="button button-secondary button-small" data-assistant-prompt="How do I borrow equipment?">Borrowing rules</button>
        <button class="button button-secondary button-small" data-assistant-prompt="Where are school events?">School events</button>
        <button class="button button-secondary button-small" data-assistant-prompt="How do I sign up?">Signup help</button>
      </div>
      <form class="assistant-input" id="assistant-form">
        <label class="visually-hidden" for="assistant-question">Ask the school assistant</label>
        <input id="assistant-question" maxlength="400" placeholder="Ask about portal features or school services…" required>
        <button class="button button-primary" type="submit">Ask</button>
      </form>
    </section>`;
  const messages = document.querySelector("#assistant-messages");
  const addMessage = (text, type) => {
    const message = document.createElement("div");
    message.className = `assistant-message ${type}`;
    message.textContent = text;
    messages.append(message);
    messages.scrollTop = messages.scrollHeight;
  };
  const answer = (question) => {
    const text = question.toLowerCase();
    if (text.includes("borrow") || text.includes("equipment") || text.includes("item")) {
      return "Students can request an item marked Available. A teacher or administrator reviews requests. At pickup, staff must verify your valid school ID and scan the item's QR code. You may hold at most 2 items, each for up to 24 hours. Late returns are flagged and suspend borrowing for 3 days.";
    }
    if (text.includes("event") || text.includes("calendar")) {
      return "Open Events in the portal sidebar to see the college calendar. Administrators publish and update events.";
    }
    if (text.includes("sign") || text.includes("account") || text.includes("login")) {
      return "Choose “Student or teacher? Create an account” on the sign-in screen and enter your details as they appear on your college profile. Matching signups activate immediately; unmatched signups need college office review.";
    }
    if (text.includes("attendance") || text.includes("course") || text.includes("tuition") || text.includes("fee")) {
      return "Use the matching page in your sidebar. Students can see their own courses, attendance, tuition, and profile. Teachers can manage attendance only for assigned sections.";
    }
    if (text.includes("help") || text.includes("contact") || text.includes("office")) {
      return "For account verification, event changes, or borrowing exceptions, contact your college office or equipment officer.";
    }
    return "I can help with account signup, events, attendance, student portal pages, and equipment borrowing. Try asking about one of those topics.";
  };
  const sendQuestion = (question) => {
    const clean = question.trim();
    if (!clean) return;
    addMessage(clean, "assistant-question");
    addMessage(answer(clean), "assistant-reply");
  };
  document.querySelector("#assistant-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const input = document.querySelector("#assistant-question");
    sendQuestion(input.value);
    input.value = "";
    input.focus();
  });
  document.querySelectorAll("[data-assistant-prompt]").forEach((button) => button.addEventListener("click", () => {
    sendQuestion(button.dataset.assistantPrompt);
  }));
}

async function renderAccounts() {
  const [accounts, students, teachers, signupRequests] = await Promise.all([
    api("/api/accounts"), api("/api/students"), api("/api/teachers"), api("/api/signup-requests"),
  ]);
  const signupRows = signupRequests.map((signup) => `<tr>
    <td>${escapeHtml(`${signup.first_name} ${signup.last_name}`)}${signup.admission_no ? `<small class="secondary-cell">Student ID: ${escapeHtml(signup.admission_no)}</small>` : ""}</td>
    <td>${escapeHtml(signup.email)}</td><td>${escapeHtml(signup.role)}</td><td>${displayDate(signup.requested_at.slice(0, 10))}</td>
    <td><div class="action-group">
      <button class="button button-primary button-small" data-action="approve-signup" data-id="${signup.id}" ${signup.profile_matched ? "" : "disabled"}>Approve</button>
      <button class="button button-danger button-small" data-action="reject-signup" data-id="${signup.id}">Reject</button>
    </div>${signup.profile_matched ? "" : '<small class="secondary-cell">Profile must match name, email, and student ID.</small>'}</td>
  </tr>`);
  const rows = accounts.map((account) => {
    const name = account.role === "admin" ? "Environment-managed administrator"
      : account.role === "teacher" ? `${account.teacher_first_name || ""} ${account.teacher_last_name || ""}`.trim()
        : `${account.student_first_name || ""} ${account.student_last_name || ""}`.trim();
    const actions = account.role === "admin" ? '<span class="muted">Managed in Render</span>' : `
      <div class="action-group">
        <button class="button button-secondary button-small" data-action="reset-account-password" data-id="${account.id}">Reset password</button>
        <button class="button button-${account.is_active ? "danger" : "secondary"} button-small" data-action="toggle-account" data-id="${account.id}" data-active="${account.is_active ? "true" : "false"}">${account.is_active ? "Deactivate" : "Activate"}</button>
      </div>`;
    return `<tr><td>${escapeHtml(name || "Unlinked profile")}</td><td>${escapeHtml(account.email)}</td>
      <td>${escapeHtml(account.role)}</td><td>${statusBadge(account.is_active ? "Active" : "Inactive")}</td><td>${actions}</td></tr>`;
  });
  pageContent.innerHTML = `${pageHeading("Login accounts", "Create and manage teacher and student access. Students can only view their own records.", null, null)}
    <section class="table-panel signup-requests-panel">
      <div class="panel-heading"><div><h2>Pending signup requests</h2><p>Matching signups activate immediately; review or approve unmatched requests here.</p></div>
        <span class="table-count">${signupRequests.length} pending</span></div>
      ${tableShell(["Applicant", "College email", "Requested role", "Submitted", "Review"], signupRows,
        emptyState("students", "No pending signups", "New student and teacher signup requests will appear here."))}
    </section>
    <div class="action-group account-create-actions">
      <button class="button button-primary" data-action="add-teacher-account">Create teacher login</button>
      <button class="button button-secondary" data-action="add-student-account">Create student login</button>
    </div>
    <section class="table-panel">${tableShell(["Linked profile", "Email", "Role", "Status", "Actions"], rows,
    emptyState("students", "No login accounts", "Create a teacher or student login account to enable portal access."))}</section>`;
  document.querySelectorAll('[data-action="approve-signup"], [data-action="reject-signup"]').forEach((button) => button.addEventListener("click", async () => {
    const action = button.dataset.action === "approve-signup" ? "approve" : "reject";
    try {
      await api(`/api/signup-requests/${button.dataset.id}/${action}`, { method: "POST", body: {} });
      toast(action === "approve" ? "Signup approved and linked to the existing profile." : "Signup request rejected.");
      await render();
    } catch (error) { toast(error.message, true); }
  }));
  document.querySelectorAll('[data-action="toggle-account"]').forEach((button) => button.addEventListener("click", async () => {
    try {
      await api(`/api/accounts/${button.dataset.id}`, {
        method: "PUT",
        body: JSON.stringify({ is_active: button.dataset.active !== "true" }),
      });
      toast(button.dataset.active === "true" ? "Account deactivated." : "Account activated.");
      await render();
    } catch (error) { toast(error.message, true); }
  }));
  document.querySelectorAll('[data-action="reset-account-password"]').forEach((button) => button.addEventListener("click", () => {
    openForm("Reset account password", [
      { name: "password", label: "New password (at least 12 characters)", type: "password", minLength: "12", required: true, full: true },
    ], {}, async (values) => {
      await api(`/api/accounts/${button.dataset.id}`, { method: "PUT", body: JSON.stringify(values) });
      toast("Password reset.");
      await render();
    });
  }));
  document.querySelectorAll('[data-action="add-teacher-account"]').forEach((button) => button.addEventListener("click", () => {
    openAccountForm("teacher", teachers);
  }));
  document.querySelectorAll('[data-action="add-student-account"]').forEach((button) => button.addEventListener("click", () => {
    openAccountForm("student", students);
  }));
}

function openAccountForm(role, profiles) {
  if (!profiles.length) {
    toast(`Add a ${role} profile before creating a login.`, true);
    return;
  }
  const isTeacher = role === "teacher";
  const profileKey = isTeacher ? "teacher_id" : "student_id";
  const roleLabel = isTeacher ? "Teacher" : "Student";
  const choices = profiles.map((profile) => ({
    value: profile.id,
    label: `${profile.first_name} ${profile.last_name}${isTeacher ? "" : ` · ${profile.admission_no}`}`,
  }));
  openForm(`Create ${roleLabel.toLowerCase()} login`, [
    { name: "email", label: "Login email", type: "email", required: true, full: true },
    { name: profileKey, label: `${roleLabel} profile`, type: "select", options: choices, required: true, full: true },
    { name: "password", label: "Initial password (at least 12 characters)", type: "password", minLength: "12", required: true, full: true },
  ], {}, async (values) => {
    await api("/api/accounts", {
      method: "POST",
      body: JSON.stringify({ ...values, role }),
    });
    toast(`${roleLabel} login created.`);
    await render();
  });
}

function openForm(title, fields, values, onSubmit) {
  document.querySelector("#dialog-title").textContent = title;
  formFields.innerHTML = fields.map((field) => {
    const value = values[field.name] ?? "";
    let control;
    if (field.type === "select") {
      const options = field.options.map((option) => typeof option === "string"
        ? { value: option, label: option }
        : option);
      control = `<select id="field-${field.name}" name="${field.name}" ${field.required ? "required" : ""}>
        ${options.map((option) => `<option value="${escapeHtml(option.value)}" ${String(value) === String(option.value) ? "selected" : ""}>${escapeHtml(option.label)}</option>`).join("")}
      </select>`;
    } else {
      const attributes = [
        `type="${escapeHtml(field.type || "text")}"`,
        field.required ? "required" : "",
        field.placeholder ? `placeholder="${escapeHtml(field.placeholder)}"` : "",
        field.min ? `min="${escapeHtml(field.min)}"` : "",
        field.max ? `max="${escapeHtml(field.max)}"` : "",
        field.step ? `step="${escapeHtml(field.step)}"` : "",
        field.minLength ? `minlength="${escapeHtml(field.minLength)}"` : "",
      ].filter(Boolean).join(" ");
      control = `<input id="field-${field.name}" name="${field.name}" ${attributes} value="${escapeHtml(value)}">`;
    }
    return `<div class="field${field.full ? " full" : ""}"><label for="field-${field.name}">${escapeHtml(field.label)}</label>${control}</div>`;
  }).join("");
  formHandler = onSubmit;
  dialog.showModal();
  formFields.querySelector("input, select")?.focus();
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!formHandler) return;
  const submitButton = document.querySelector("#dialog-submit");
  submitButton.disabled = true;
  const values = Object.fromEntries(new FormData(form).entries());
  try {
    await formHandler(values);
    dialog.close();
  } catch (error) {
    toast(error.message, true);
  } finally {
    submitButton.disabled = false;
  }
});

function closeDialog() {
  dialog.close();
  formHandler = null;
}
document.querySelector("#dialog-close").addEventListener("click", closeDialog);
document.querySelector("#dialog-cancel").addEventListener("click", closeDialog);
dialog.addEventListener("click", (event) => {
  if (event.target === dialog) closeDialog();
});
document.querySelector("#qr-dialog-close").addEventListener("click", () => qrDialog.close());
qrDialog.addEventListener("close", stopQrScanner);
document.querySelector("#qr-start-scanner").addEventListener("click", startQrScanner);
document.querySelector("#qr-lookup-form").addEventListener("submit", (event) => {
  event.preventDefault();
  lookupEquipmentTag(document.querySelector("#qr-tag-input").value)
    .catch((error) => { document.querySelector("#qr-scan-status").textContent = error.message; });
});

document.addEventListener("click", async (event) => {
  const nav = event.target.closest("[data-page]");
  if (nav && pageTitles[nav.dataset.page]) {
    event.preventDefault();
    state.page = nav.dataset.page;
    state.search = "";
    await render();
    return;
  }

  const action = event.target.closest("[data-action]");
  if (!action) return;
  if (action.dataset.action === "add-student") {
    try { openStudentForm(await api("/api/programs")); } catch (error) { toast(error.message, true); }
  } else if (action.dataset.action === "add-teacher") {
    try { openTeacherForm(await api("/api/departments")); } catch (error) { toast(error.message, true); }
  } else if (action.dataset.action === "add-department") {
    openDepartmentForm();
  } else if (action.dataset.action === "add-program") {
    try {
      const departments = await api("/api/departments");
      if (!departments.length) {
        toast("Add a department before creating a program.", true);
        return;
      }
      openProgramForm(departments);
    } catch (error) { toast(error.message, true); }
  } else if (action.dataset.action === "add-course") {
    try {
      const departments = await api("/api/departments");
      if (!departments.length) {
        toast("Add a department before creating a course.", true);
        return;
      }
      openCourseForm(departments);
    } catch (error) { toast(error.message, true); }
  } else if (action.dataset.action === "add-section") {
    try {
      const [courses, teachers] = await Promise.all([api("/api/courses"), api("/api/teachers")]);
      if (!courses.length) {
        toast("Add a course before creating a section.", true);
        return;
      }
      openSectionForm(courses, teachers);
    } catch (error) { toast(error.message, true); }
  } else if (action.dataset.action === "add-event") {
    openEventForm();
  } else if (action.dataset.action === "add-equipment") {
    openEquipmentForm();
  } else if (action.dataset.action === "section-roster") {
    state.selectedSectionId = Number(action.dataset.id);
    state.page = "roster";
    await render();
  } else if (action.dataset.action === "section-attendance") {
    state.selectedSectionId = Number(action.dataset.id);
    state.page = "attendance";
    await render();
  } else if (action.dataset.action === "enroll-section") {
    try {
      const students = await api("/api/students");
      if (!students.length) {
        toast("Add a student before enrolling them.", true);
        return;
      }
      const sectionId = Number(action.dataset.id);
      openForm("Enroll a student", [
        {
          name: "student_id", label: "Student", type: "select", options: students.map((student) => ({
            value: student.id, label: `${student.first_name} ${student.last_name} · ${student.admission_no}`,
          })), required: true, full: true
        },
      ], {}, async (values) => {
        await api("/api/enrollments", { method: "POST", body: JSON.stringify({ ...values, section_id: sectionId }) });
        toast("Student enrolled.");
        await render();
      });
    } catch (error) { toast(error.message, true); }
  } else if (action.dataset.action === "refresh") {
    render();
  }
});

document.querySelector("#mobile-menu").addEventListener("click", () => {
  document.querySelector("#sidebar").classList.toggle("open");
});

logoutButton.addEventListener("click", async () => {
  try {
    const wasAdmin = state.user?.role === "admin";
    await api("/api/auth/logout", { method: "POST" });
    state.csrfToken = null;
    logoutButton.hidden = true;
    if (wasAdmin && !isAdminLoginPath()) {
      window.location.assign("/admin");
      return;
    }
    showLogin();
  } catch (error) {
    toast(error.message, true);
  }
});

todayLabel.textContent = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" }).format(new Date());
initialize();

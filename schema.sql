PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS departments (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  code TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS programs (
  id INTEGER PRIMARY KEY,
  department_id INTEGER NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  degree TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS teachers (
  id INTEGER PRIMARY KEY,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  subject TEXT NOT NULL,
  email TEXT UNIQUE,
  phone TEXT,
  department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS courses (
  id INTEGER PRIMARY KEY,
  department_id INTEGER NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  units REAL NOT NULL DEFAULT 3 CHECK (units > 0),
  description TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS classes (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  grade TEXT NOT NULL,
  section TEXT NOT NULL,
  room TEXT,
  teacher_id INTEGER REFERENCES teachers(id) ON DELETE SET NULL,
  academic_year TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (grade, section, academic_year)
);

CREATE TABLE IF NOT EXISTS students (
  id INTEGER PRIMARY KEY,
  admission_no TEXT NOT NULL UNIQUE,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  gender TEXT NOT NULL DEFAULT 'Not specified'
    CHECK (gender IN ('Female', 'Male', 'Other', 'Not specified')),
  date_of_birth TEXT,
  guardian_name TEXT,
  guardian_phone TEXT,
  email TEXT,
  status TEXT NOT NULL DEFAULT 'Active'
    CHECK (status IN ('Active', 'Inactive')),
  class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL,
  program_id INTEGER REFERENCES programs(id) ON DELETE SET NULL,
  year_level INTEGER CHECK (year_level IS NULL OR year_level BETWEEN 1 AND 8),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS academic_sections (
  id INTEGER PRIMARY KEY,
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE RESTRICT,
  teacher_id INTEGER REFERENCES teachers(id) ON DELETE SET NULL,
  section_code TEXT NOT NULL,
  academic_year TEXT NOT NULL,
  semester TEXT NOT NULL,
  room TEXT,
  schedule TEXT,
  capacity INTEGER CHECK (capacity IS NULL OR capacity > 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (course_id, section_code, academic_year, semester)
);

CREATE TABLE IF NOT EXISTS enrollments (
  id INTEGER PRIMARY KEY,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  section_id INTEGER NOT NULL REFERENCES academic_sections(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'Enrolled'
    CHECK (status IN ('Enrolled', 'Dropped', 'Completed')),
  enrolled_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (student_id, section_id)
);

CREATE TABLE IF NOT EXISTS section_attendance (
  id INTEGER PRIMARY KEY,
  enrollment_id INTEGER NOT NULL REFERENCES enrollments(id) ON DELETE CASCADE,
  attendance_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('Present', 'Absent', 'Late')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (enrollment_id, attendance_date)
);

CREATE TABLE IF NOT EXISTS attendance (
  id INTEGER PRIMARY KEY,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  attendance_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('Present', 'Absent', 'Late')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (student_id, attendance_date)
);

CREATE TABLE IF NOT EXISTS fee_invoices (
  id INTEGER PRIMARY KEY,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  term TEXT NOT NULL,
  amount_due REAL NOT NULL CHECK (amount_due > 0),
  amount_paid REAL NOT NULL DEFAULT 0 CHECK (amount_paid >= 0 AND amount_paid <= amount_due),
  due_date TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (student_id, term)
);

CREATE TABLE IF NOT EXISTS fee_payments (
  id INTEGER PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES fee_invoices(id) ON DELETE CASCADE,
  amount REAL NOT NULL CHECK (amount > 0),
  payment_date TEXT NOT NULL,
  reference TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'teacher', 'student')),
  teacher_id INTEGER UNIQUE REFERENCES teachers(id) ON DELETE CASCADE,
  student_id INTEGER UNIQUE REFERENCES students(id) ON DELETE CASCADE,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  borrow_suspended_until TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (
    (role = 'admin' AND teacher_id IS NULL AND student_id IS NULL) OR
    (role = 'teacher' AND teacher_id IS NOT NULL AND student_id IS NULL) OR
    (role = 'student' AND student_id IS NOT NULL AND teacher_id IS NULL)
  )
);

CREATE TABLE IF NOT EXISTS signup_requests (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('teacher', 'student')),
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  admission_no TEXT,
  status TEXT NOT NULL DEFAULT 'Pending'
    CHECK (status IN ('Pending', 'Approved', 'Rejected')),
  requested_at TEXT NOT NULL DEFAULT (datetime('now')),
  reviewed_at TEXT,
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  linked_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS school_events (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  location TEXT,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (ends_at > starts_at)
);

CREATE TABLE IF NOT EXISTS equipment_items (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  tag_code TEXT NOT NULL UNIQUE,
  category TEXT,
  description TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS equipment_loans (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES equipment_items(id) ON DELETE RESTRICT,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'Requested'
    CHECK (status IN ('Requested', 'Approved', 'Checked out', 'Returned', 'Rejected')),
  requested_at TEXT NOT NULL DEFAULT (datetime('now')),
  approved_at TEXT,
  approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  checked_out_at TEXT,
  due_at TEXT,
  checked_out_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  school_id_verified INTEGER NOT NULL DEFAULT 0 CHECK (school_id_verified IN (0, 1)),
  returned_at TEXT,
  returned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  late_flag INTEGER NOT NULL DEFAULT 0 CHECK (late_flag IN (0, 1))
);

CREATE INDEX IF NOT EXISTS idx_students_class_id ON students(class_id);
CREATE INDEX IF NOT EXISTS idx_courses_department_id ON courses(department_id);
CREATE INDEX IF NOT EXISTS idx_sections_teacher_id ON academic_sections(teacher_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_section_id ON enrollments(section_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_student_id ON enrollments(student_id);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance(attendance_date);
CREATE INDEX IF NOT EXISTS idx_section_attendance_date ON section_attendance(attendance_date);
CREATE INDEX IF NOT EXISTS idx_fee_invoices_student_id ON fee_invoices(student_id);
CREATE INDEX IF NOT EXISTS idx_signup_requests_status ON signup_requests(status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_signup_pending_email ON signup_requests(email) WHERE status = 'Pending';
CREATE INDEX IF NOT EXISTS idx_events_starts_at ON school_events(starts_at);
CREATE INDEX IF NOT EXISTS idx_equipment_loans_student_id ON equipment_loans(student_id, status);
CREATE INDEX IF NOT EXISTS idx_equipment_loans_item_id ON equipment_loans(item_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_equipment_one_active_loan
  ON equipment_loans(item_id) WHERE status IN ('Approved', 'Checked out');
CREATE UNIQUE INDEX IF NOT EXISTS idx_equipment_pending_request
  ON equipment_loans(item_id, student_id) WHERE status = 'Requested';

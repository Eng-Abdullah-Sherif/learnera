/* ============================================================================
   LearnEra - coordinator dashboard
   A coordinator manages one or more courses (linked through coordinator_courses).
   Sections: Attendance, Course files, Announcements.
   Row Level Security limits every read and write to the coordinator's courses.
   ========================================================================== */
(function () {
  "use strict";

  var db = App.db;
  var $ = function (id) { return document.getElementById(id); };

  var profile = null;
  var state = {
    courses: [],
    students: [],
    attendance: {},   /* studentId -> "present" | "absent" */
    files: [],
    announcements: [],
    /* Data behind the students table, kept so a clicked row opens at once. */
    tableStudents: [],
    tableDates: [],
    tableMarks: {},       /* studentId|sessionDate -> "present" | "absent" */
    tableCourseId: "",
    tableAssignments: [], /* assignments of the shown course */
    tableSubmitted: {}    /* studentId -> { assignmentId: true } */
  };

  function emptyBlock(text) { return '<div class="empty">' + App.esc(text) + "</div>"; }
  function sanitizeName(name) { return String(name).replace(/[^a-zA-Z0-9._-]/g, "-").slice(-60) || "file"; }
  function setError(el, message) {
    if (!message) { el.hidden = true; el.textContent = ""; return; }
    el.textContent = message;
    el.hidden = false;
  }
  function busy(btn, isBusy, label) {
    btn.disabled = isBusy;
    btn.innerHTML = isBusy ? '<span class="spinner"></span> ' + App.esc(label) : App.esc(label);
  }
  function courseOptions(selectedId) {
    return state.courses.map(function (c) {
      return '<option value="' + c.id + '"' + (c.id === selectedId ? " selected" : "") + ">" + App.esc(c.name) + "</option>";
    }).join("");
  }
  function keepValue(select, html) {
    var previous = select.value;
    select.innerHTML = html;
    if (previous) select.value = previous;
    if (!select.value) select.selectedIndex = 0;
  }

  /* ======================= Navigation ======================= */
  function bindNav() {
    document.querySelectorAll(".nav-item").forEach(function (btn) {
      btn.addEventListener("click", function () {
        document.querySelectorAll(".nav-item").forEach(function (b) {
          var on = b === btn;
          b.classList.toggle("active", on);
          b.setAttribute("aria-selected", String(on));
        });
        document.querySelectorAll(".section").forEach(function (s) {
          s.classList.toggle("active", s.id === "section-" + btn.dataset.section);
        });
        if (btn.dataset.section === "students") loadStudentsTable();
        if (btn.dataset.section === "studentview") App.mountStudentView("studentViewRoot", state.courses);
      });
    });
  }

  /* ======================= Courses ======================= */
  async function loadMyCourses() {
    var res = await db.from("coordinator_courses")
      .select("course_id, courses:course_id(id, name, description, location, course_dates)")
      .order("created_at", { ascending: true });
    if (res.error) { App.toast(res.error.message, "error"); return; }
    state.courses = (res.data || []).map(function (r) { return r.courses; }).filter(Boolean);

    var options = state.courses.length ? courseOptions() : '<option value="">No courses assigned</option>';
    ["attCourse", "filesCourse", "annCourse", "fileCourse", "annFormCourse", "studentsCourse"].forEach(function (id) {
      keepValue($(id), options);
    });

    var hasCourses = state.courses.length > 0;
    ["attCourse", "filesCourse", "annCourse", "studentsCourse"].forEach(function (id) {
      $(id).disabled = !hasCourses;
    });
    $("addFileBtn").disabled = !hasCourses;
    $("addAnnBtn").disabled = !hasCourses;
    $("attSaveBtn").disabled = !hasCourses;
    $("attHint").textContent = hasCourses ? "" : "An administrator has not linked any course to you yet.";
    fillAttDates();
  }

  /* The session date can only be one of the dates the course actually runs on. */
  function fillAttDates() {
    var course = state.courses.find(function (c) { return c.id === $("attCourse").value; });
    var dates = (course && course.course_dates ? course.course_dates.slice() : []).sort();
    var sel = $("attDate");
    sel.innerHTML = dates.length
      ? dates.map(function (d) { return '<option value="' + d + '">' + App.esc(App.dateLabel(d)) + "</option>"; }).join("")
      : '<option value="">No dates set</option>';
    sel.disabled = !dates.length;
    if (dates.length) {
      var today = App.todayISO();
      sel.value = dates.indexOf(today) !== -1 ? today : dates[0];
    }
  }

  /* ======================= Attendance ======================= */
  function studentRow(s) {
    var present = state.attendance[s.id] === "present";
    var name = s.full_name || s.email || "Student";
    return '<div class="row">' +
      App.avatarMarkup(s.avatar_url, name, "avatar-md", s.avatar_position) +
      '<div class="row-main row-grow">' +
        '<span class="title">' + App.esc(name) + "</span>" +
        '<span class="sub">ID: ' + App.esc(s.member_id || "—") + "</span>" +
      "</div>" +
      '<div class="seg" data-student="' + s.id + '">' +
        '<button type="button" class="seg-btn seg-present' + (present ? " active" : "") + '" data-mark="present">Present</button>' +
      "</div></div>";
  }

  function renderAttendance() {
    var list = $("attList");
    if (!state.students.length) {
      list.innerHTML = emptyBlock("No students are enrolled in this course yet.");
      return;
    }
    list.innerHTML = state.students.map(studentRow).join("");
  }

  async function loadAttendance() {
    var list = $("attList");
    var courseId = $("attCourse").value;
    var date = $("attDate").value;
    state.students = [];
    state.attendance = {};
    if (!courseId) { list.innerHTML = emptyBlock("Choose a course to see its students."); return; }
    if (!date) { list.innerHTML = emptyBlock("This course has no session dates yet."); return; }

    list.innerHTML = emptyBlock("Loading…");

    var students = await db.from("profiles")
      .select("id, full_name, email, member_id, avatar_url, avatar_position")
      .eq("role", "student")
      .eq("course_id", courseId)
      .order("member_id", { ascending: true });
    if (students.error) { list.innerHTML = emptyBlock(students.error.message); return; }
    state.students = (students.data || []).sort(App.byMemberId);

    var existing = await db.from("attendance")
      .select("student_id, status")
      .eq("course_id", courseId)
      .eq("session_date", date);
    if (existing.error) { list.innerHTML = emptyBlock(existing.error.message); return; }
    (existing.data || []).forEach(function (r) { state.attendance[r.student_id] = r.status; });

    renderAttendance();
  }

  /* Only "present" is marked. Any student left unmarked counts as absent. */
  function markAttendance(studentId) {
    if (state.attendance[studentId] === "present") delete state.attendance[studentId];
    else state.attendance[studentId] = "present";
    var group = $("attList").querySelector('[data-student="' + studentId + '"]');
    if (!group) return;
    var present = state.attendance[studentId] === "present";
    group.querySelectorAll(".seg-btn").forEach(function (b) {
      b.classList.toggle("active", present);
    });
  }

  async function saveAttendance() {
    var courseId = $("attCourse").value;
    var date = $("attDate").value;
    if (!courseId || !date) return App.toast("Choose a course and a date first.", "error");

    var btn = $("attSaveBtn");
    busy(btn, true, "Saving…");
    try {
      var del = await db.from("attendance").delete().eq("course_id", courseId).eq("session_date", date);
      if (del.error) throw new Error(del.error.message);

      /* Record everyone: the marked ones are present, the rest are absent. This
         way the students table can tell an absence from a not-yet-recorded date. */
      var rows = state.students.map(function (s) {
        return {
          student_id: s.id,
          course_id: courseId,
          session_date: date,
          status: state.attendance[s.id] === "present" ? "present" : "absent"
        };
      });
      if (rows.length) {
        var ins = await db.from("attendance").insert(rows);
        if (ins.error) throw new Error(ins.error.message);
      }
      App.toast("Attendance saved.", "success");
      await loadAttendance();
    } catch (err) {
      App.toast(err.message, "error");
    } finally {
      busy(btn, false, "Save attendance");
    }
  }

  /* Builds a wa.me link from a stored number, or "" when there is none.
     Spaces and symbols are dropped and a leading international "00" is removed. */
  function waLink(number) {
    var digits = String(number || "").replace(/[^\d]/g, "");
    if (digits.slice(0, 2) === "00") digits = digits.slice(2);
    return digits ? "https://wa.me/" + digits : "";
  }

  /* ======================= Students table ======================= */
  async function loadStudentsTable() {
    var wrap = $("studentsTableWrap");
    var courseId = $("studentsCourse").value;
    if (!courseId) { wrap.innerHTML = emptyBlock("Choose a course to see its students."); return; }

    var course = state.courses.find(function (c) { return c.id === courseId; });
    var dates = (course && course.course_dates ? course.course_dates.slice() : []).sort();
    if (!dates.length) { wrap.innerHTML = emptyBlock("This course has no dates yet."); return; }

    wrap.innerHTML = emptyBlock("Loading…");

    var studentsRes = await db.from("profiles")
      .select("id, full_name, email, member_id, avatar_url, avatar_position, whatsapp")
      .eq("role", "student")
      .eq("course_id", courseId)
      .order("member_id", { ascending: true });
    if (studentsRes.error) { wrap.innerHTML = emptyBlock(studentsRes.error.message); return; }
    var students = (studentsRes.data || []).sort(App.byMemberId);
    if (!students.length) { wrap.innerHTML = emptyBlock("No students are enrolled in this course yet."); return; }

    var attRes = await db.from("attendance")
      .select("student_id, session_date, status")
      .eq("course_id", courseId);
    if (attRes.error) { wrap.innerHTML = emptyBlock(attRes.error.message); return; }
    var marks = {};
    (attRes.data || []).forEach(function (r) { marks[r.student_id + "|" + r.session_date] = r.status; });

    /* Assignments of the course and which students already turned them in, so a
       clicked row shows the submission state without another round trip. */
    var assignRes = await db.from("assignments")
      .select("id, title")
      .eq("course_id", courseId)
      .order("created_at", { ascending: true });
    var assignments = assignRes.data || [];
    var submitted = {};
    if (assignments.length) {
      var subsRes = await db.from("assignment_submissions")
        .select("student_id, assignment_id")
        .in("assignment_id", assignments.map(function (a) { return a.id; }));
      (subsRes.data || []).forEach(function (r) {
        (submitted[r.student_id] || (submitted[r.student_id] = {}))[r.assignment_id] = true;
      });
    }

    state.tableStudents = students;
    state.tableDates = dates;
    state.tableMarks = marks;
    state.tableCourseId = courseId;
    state.tableAssignments = assignments;
    state.tableSubmitted = submitted;

    var head = '<tr><th class="att-th-name">Student</th>' + dates.map(function (d) {
      return '<th class="att-th-date">' + App.esc(App.dateLabel(d)) + "</th>";
    }).join("") + "</tr>";

    var body = students.map(function (s) {
      var cells = dates.map(function (d) {
        var st = marks[s.id + "|" + d];
        var cls = st === "present" ? "is-present" : st === "absent" ? "is-absent" : "is-none";
        return '<td class="att-cell ' + cls + '"></td>';
      }).join("");
      var wa = waLink(s.whatsapp);
      return '<tr class="row-clickable" data-student-id="' + s.id + '"><td class="att-name">' +
        '<span class="att-name-row">' +
          '<span class="title">' + App.esc(s.full_name || s.email || "Student") + "</span>" +
          (wa ? '<a class="btn btn-sm wa-btn" href="' + App.esc(wa) + '" target="_blank" rel="noopener">WhatsApp</a>' : "") +
        "</span>" +
        '<span class="sub">ID: ' + App.esc(s.member_id || "—") + "</span>" +
        "</td>" + cells + "</tr>";
    }).join("");

    wrap.innerHTML = '<div class="att-table-scroll"><table class="att-table"><thead>' + head +
      "</thead><tbody>" + body + "</tbody></table></div>";
  }

  /* Opens the popup card of one student with the photo, the attendance and
     absence day counts, the completion rate and the assignment submission
     state. It reads the data already gathered for the table, so it opens at
     once without another round trip to the database. */
  function openStudentCard(id) {
    var student = state.tableStudents.find(function (s) { return s.id === id; });
    if (!student) return;
    var name = student.full_name || student.email || "Student";
    var dates = state.tableDates || [];

    var present = 0;
    var absent = 0;
    dates.forEach(function (d) {
      var st = state.tableMarks[student.id + "|" + d];
      if (st === "present") present += 1;
      else if (st === "absent") absent += 1;
    });
    var total = dates.length;
    var pct = total ? Math.min(100, Math.round((present / total) * 100)) : 0;

    var subs = state.tableSubmitted[student.id] || {};
    var done = state.tableAssignments.filter(function (a) { return subs[a.id]; }).length;
    var assignments = state.tableAssignments.length
      ? '<ul class="stu-assign">' + state.tableAssignments.map(function (a) {
          var ok = !!subs[a.id];
          return '<li><span class="title">' + App.esc(a.title) + "</span>" +
            '<span class="badge ' + (ok ? "badge-green" : "badge-rose") + '">' +
            (ok ? "Submitted" : "Not submitted") + "</span></li>";
        }).join("") + "</ul>"
      : '<p class="muted">No assignments for this course yet.</p>';

    var wa = waLink(student.whatsapp);

    $("studentModalBody").innerHTML =
      '<div class="stu-card">' +
        App.avatarMarkup(student.avatar_url, name, "avatar-xl", student.avatar_position) +
        '<div class="stu-card-info">' +
          '<h3>' + App.esc(name) + "</h3>" +
          '<span class="sub">ID: ' + App.esc(student.member_id || "—") + "</span>" +
          (wa ? '<a class="btn btn-sm wa-btn" href="' + App.esc(wa) + '" target="_blank" rel="noopener">WhatsApp</a>' : "") +
        "</div>" +
      "</div>" +
      '<div class="stats-inline">' +
        '<div class="stat stat-green"><span class="stat-label">Attendance</span>' +
          '<span class="stat-value">' + present + "<small>days</small></span></div>" +
        '<div class="stat stat-rose"><span class="stat-label">Absence</span>' +
          '<span class="stat-value">' + absent + "<small>days</small></span></div>" +
        '<div class="stat stat-violet"><span class="stat-label">Completion</span>' +
          '<span class="stat-value">' + pct + "<small>%</small></span>" +
          '<div class="progress"><span style="width:' + pct + '%"></span></div></div>' +
      "</div>" +
      '<h3 class="acc-detail-sub">Assignments (' + done + "/" + state.tableAssignments.length + ")</h3>" +
      assignments;

    App.openModal("studentModal");
  }

  /* ======================= Course files ======================= */
  async function loadCourseFiles() {
    var list = $("filesList");
    var courseId = $("filesCourse").value;
    if (!courseId) {
      state.files = [];
      $("navCountFiles").textContent = 0;
      list.innerHTML = emptyBlock("Choose a course to see its files.");
      return;
    }
    var res = await db.from("course_files")
      .select("id, title, file_path, uploaded_at")
      .eq("course_id", courseId)
      .order("uploaded_at", { ascending: false });
    if (res.error) { list.innerHTML = emptyBlock(res.error.message); return; }
    state.files = res.data || [];
    $("navCountFiles").textContent = state.files.length;
    if (!state.files.length) { list.innerHTML = emptyBlock('No files yet. Use "Upload file" to share one.'); return; }

    list.innerHTML = state.files.map(function (f) {
      return '<div class="row">' +
        '<div class="row-main row-grow">' +
          '<span class="title">' + App.esc(f.title) + "</span>" +
          '<span class="sub">Uploaded ' + App.fmtDate(f.uploaded_at) + "</span>" +
        "</div>" +
        '<div class="row-actions">' +
          '<button type="button" class="btn btn-sm" data-download-file="' + App.esc(f.file_path) + '">Download</button>' +
          '<button type="button" class="btn btn-sm btn-danger" data-del-file="' + f.id + '">Delete</button>' +
        "</div></div>";
    }).join("");
  }

  async function onSubmitFile(e) {
    e.preventDefault();
    var errBox = $("fileError");
    setError(errBox, "");
    var courseId = $("fileCourse").value;
    var title = $("fileTitle").value.trim();
    var file = $("fileFile").files[0];
    if (!courseId) return setError(errBox, "Choose a course.");
    if (!title) return setError(errBox, "Enter a title.");
    if (!file) return setError(errBox, "Choose a file.");
    if (file.size > 25 * 1024 * 1024) return setError(errBox, "File must be smaller than 25 MB.");

    var btn = $("fileSubmit");
    busy(btn, true, "Uploading…");
    try {
      var path = courseId + "/" + Date.now() + "-" + sanitizeName(file.name);
      var up = await db.storage.from(App.COURSE_FILE_BUCKET).upload(path, file, { cacheControl: "3600" });
      if (up.error) throw new Error("Upload failed: " + up.error.message);
      var ins = await db.from("course_files").insert({ course_id: courseId, title: title, file_path: path, author_id: profile.id });
      if (ins.error) throw new Error("File uploaded, but saving the record failed: " + ins.error.message);

      e.target.reset();
      $("filesCourse").value = courseId;
      App.closeModal("fileModal");
      await loadCourseFiles();
      App.toast("File uploaded.", "success");
    } catch (err) {
      setError(errBox, err.message);
    } finally {
      busy(btn, false, "Upload file");
    }
  }

  async function deleteCourseFile(id) {
    var f = state.files.find(function (x) { return x.id === id; });
    if (!f) return;
    if (!confirm('Delete "' + f.title + '"?')) return;
    await db.storage.from(App.COURSE_FILE_BUCKET).remove([f.file_path]);
    var res = await db.from("course_files").delete().eq("id", id);
    if (res.error) return App.toast(res.error.message, "error");
    await loadCourseFiles();
    App.toast("File deleted.", "success");
  }

  /* ======================= Announcements ======================= */
  async function loadAnnouncements() {
    var list = $("annList");
    var courseId = $("annCourse").value;
    if (!courseId) {
      state.announcements = [];
      $("navCountAnn").textContent = 0;
      list.innerHTML = emptyBlock("Choose a course to see its announcements.");
      return;
    }
    var res = await db.from("announcements")
      .select("id, title, body, created_at")
      .eq("course_id", courseId)
      .order("created_at", { ascending: false });
    if (res.error) { list.innerHTML = emptyBlock(res.error.message); return; }
    state.announcements = res.data || [];
    $("navCountAnn").textContent = state.announcements.length;
    if (!state.announcements.length) { list.innerHTML = emptyBlock('No announcements yet. Use "New announcement" to post one.'); return; }

    list.innerHTML = state.announcements.map(function (a) {
      return '<div class="row" style="flex-direction:column;align-items:stretch;gap:8px">' +
        '<div class="row">' +
          '<div class="row-main row-grow">' +
            '<span class="title">' + App.esc(a.title) + "</span>" +
            '<span class="sub">Posted ' + App.fmtDate(a.created_at) + "</span>" +
          "</div>" +
          '<div class="row-actions">' +
            '<button type="button" class="btn btn-sm btn-danger" data-del-ann="' + a.id + '">Delete</button>' +
          "</div>" +
        "</div>" +
        (a.body ? '<p class="muted" style="font-size:.88rem">' + App.esc(a.body) + "</p>" : "") +
      "</div>";
    }).join("");
  }

  async function onSubmitAnnouncement(e) {
    e.preventDefault();
    var errBox = $("annError");
    setError(errBox, "");
    var courseId = $("annFormCourse").value;
    var title = $("annTitle").value.trim();
    if (!courseId) return setError(errBox, "Choose a course.");
    if (!title) return setError(errBox, "Enter a title.");

    var btn = $("annSubmit");
    busy(btn, true, "Posting…");
    try {
      var ins = await db.from("announcements").insert({
        course_id: courseId,
        title: title,
        body: $("annBody").value.trim() || null,
        author_id: profile.id
      });
      if (ins.error) throw new Error(ins.error.message);

      e.target.reset();
      $("annCourse").value = courseId;
      App.closeModal("annModal");
      await loadAnnouncements();
      App.toast("Announcement posted.", "success");
    } catch (err) {
      setError(errBox, err.message);
    } finally {
      busy(btn, false, "Post announcement");
    }
  }

  async function deleteAnnouncement(id) {
    var a = state.announcements.find(function (x) { return x.id === id; });
    if (!a) return;
    if (!confirm('Delete "' + a.title + '"?')) return;
    var res = await db.from("announcements").delete().eq("id", id);
    if (res.error) return App.toast(res.error.message, "error");
    await loadAnnouncements();
    App.toast("Announcement deleted.", "success");
  }

  /* ======================= Shared file download ======================= */
  async function download(bucket, path, btn) {
    var label = btn.textContent;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>';
    var res = await db.storage.from(bucket).createSignedUrl(path, 300);
    btn.disabled = false;
    btn.textContent = label;
    if (res.error) return App.toast("Could not open the file: " + res.error.message, "error");
    window.open(res.data.signedUrl, "_blank", "noopener");
  }

  /* ======================= Events + boot ======================= */
  function bindEvents() {
    $("attCourse").addEventListener("change", function () { fillAttDates(); loadAttendance(); });
    $("attDate").addEventListener("change", loadAttendance);
    $("attSaveBtn").addEventListener("click", saveAttendance);
    $("studentsCourse").addEventListener("change", loadStudentsTable);
    $("studentsTableWrap").addEventListener("click", function (e) {
      if (e.target.closest(".wa-btn")) return; /* keep the WhatsApp link usable */
      var row = e.target.closest("[data-student-id]");
      if (row) openStudentCard(row.dataset.studentId);
    });
    $("attList").addEventListener("click", function (e) {
      var btn = e.target.closest("[data-mark]");
      if (!btn) return;
      var group = btn.closest("[data-student]");
      if (group) markAttendance(group.dataset.student);
    });

    $("filesCourse").addEventListener("change", loadCourseFiles);
    $("addFileBtn").addEventListener("click", function () {
      setError($("fileError"), "");
      $("fileForm").reset();
      if ($("filesCourse").value) $("fileCourse").value = $("filesCourse").value;
      App.openModal("fileModal");
    });
    $("fileForm").addEventListener("submit", onSubmitFile);
    $("filesList").addEventListener("click", function (e) {
      var dl = e.target.closest("[data-download-file]");
      if (dl) return download(App.COURSE_FILE_BUCKET, dl.dataset.downloadFile, dl);
      var del = e.target.closest("[data-del-file]");
      if (del) return deleteCourseFile(del.dataset.delFile);
    });

    $("annCourse").addEventListener("change", loadAnnouncements);
    $("addAnnBtn").addEventListener("click", function () {
      setError($("annError"), "");
      $("annForm").reset();
      if ($("annCourse").value) $("annFormCourse").value = $("annCourse").value;
      App.openModal("annModal");
    });
    $("annForm").addEventListener("submit", onSubmitAnnouncement);
    $("annList").addEventListener("click", function (e) {
      var del = e.target.closest("[data-del-ann]");
      if (del) return deleteAnnouncement(del.dataset.delAnn);
    });
  }

  async function init() {
    var auth = await App.requireAuth("coordinator");
    if (!auth) return;
    profile = auth.profile;
    App.renderTopbar(profile);
    bindNav();
    bindEvents();
    await loadMyCourses();
    await Promise.all([loadAttendance(), loadStudentsTable(), loadCourseFiles(), loadAnnouncements()]);

    App.setNotifications([
      { title: state.courses.length + " courses", text: "Courses you coordinate." },
      { title: state.students.length + " students", text: "Students in the selected course." },
      { title: state.announcements.length + " announcements", text: "Posted for the selected course." }
    ]);
  }

  init();
})();

#!/usr/bin/env node

const { Command } = require("commander");
const chalk = require("chalk");
const figlet = require("figlet");
const fs = require("fs");
const path = require("path");
const boxen = require("boxen");
const crypto = require("crypto");
const { execSync } = require("child_process");

const program = new Command();

const DB_PATH = path.join(__dirname, "../data/db.json");
const ARCHIVE_PATH = path.join(__dirname, "../data/archive.json");

// ---------- HELPERS ----------
function colorize(color, text) {
  const fn = chalk[color] || chalk.white;
  return fn(text);
}

function safeParseJSON(file, fallback = []) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch {
    console.log(chalk.red(`Database corrupted: ${path.basename(file)}`));
    return fallback;
  }
}

function atomicWrite(file, data) {
  const tmp = `${file}.tmp`;

  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

function parseDueDate(input) {
  if (!input) return null;

  const ts = new Date(input).getTime();

  if (isNaN(ts)) {
    console.log(chalk.red("Invalid due date"));
    process.exit(1);
  }

  return ts;
}

function parseEstimate(input) {
  if (!input) return null;

  const num = parseInt(input, 10);

  if (isNaN(num) || num < 0) {
    console.log(chalk.red("Estimate must be a positive number"));
    process.exit(1);
  }

  return num;
}

function escapeCSV(value) {
  return String(value || "").replace(/"/g, '""');
}

function sendDesktopNotification(title, body, urgency = "normal") {
  try {
    const safeTitle = title.replace(/"/g, '\\"');
    const safeBody = body.replace(/"/g, '\\"').replace(/\n/g, "\\n");

    execSync(
      `notify-send -u ${urgency} "${safeTitle}" "${safeBody}"`,
      { stdio: "ignore" }
    );
  } catch {
    // notify-send not available or failed silently
  }
}

function resolveTask(tasks, id) {
  if (id.length < 4) {
    console.log(chalk.red("Use at least 4 chars of ID"));
    process.exit(1);
  }

  const matches = tasks.filter(
    (t) => t.id === id || t.id.endsWith(id)
  );

  if (matches.length === 0) {
    console.log(chalk.red("Task not found"));
    process.exit(1);
  }

  if (matches.length > 1) {
    console.log(chalk.red("Ambiguous ID"));
    console.log(
      chalk.yellow(
        matches.map((t) => `${t.title} (${t.id})`).join("\n")
      )
    );
    process.exit(1);
  }

  return matches[0];
}

// ---------- DB ----------
function ensureDB() {
  const dir = path.dirname(DB_PATH);

  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  if (!fs.existsSync(DB_PATH)) {
    fs.writeFileSync(DB_PATH, "[]");
  }

  if (!fs.existsSync(ARCHIVE_PATH)) {
    fs.writeFileSync(ARCHIVE_PATH, "[]");
  }
}

function load() {
  ensureDB();
  return safeParseJSON(DB_PATH);
}

function save(data) {
  ensureDB();
  atomicWrite(DB_PATH, data);
}

function loadArchive() {
  ensureDB();
  return safeParseJSON(ARCHIVE_PATH);
}

function saveArchive(data) {
  ensureDB();
  atomicWrite(ARCHIVE_PATH, data);
}

// ---------- UI ----------
const getPriorityColor = (priority) => {
  switch (priority) {
    case "HIGH":
      return "red";
    case "MEDIUM":
      return "yellow";
    case "LOW":
      return "cyan";
    default:
      return "white";
  }
};

const getStatusColor = (status) => {
  switch (status) {
    case "todo":
      return "yellow";
    case "doing":
      return "blue";
    case "done":
      return "green";
    default:
      return "white";
  }
};

const getPrioritySymbol = (priority) => {
  switch (priority) {
    case "HIGH":
      return "🔴";
    case "MEDIUM":
      return "🟡";
    case "LOW":
      return "🟢";
    default:
      return "⚪";
  }
};

const formatDate = (timestamp) => {
  if (!timestamp || isNaN(timestamp)) {
    return "No deadline";
  }

  const date = new Date(timestamp);

  if (isNaN(date.getTime())) {
    return "Invalid date";
  }

  return (
    date.toLocaleDateString() +
    " " +
    date.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    })
  );
};

const isOverdue = (dueDate) => {
  return (
    dueDate &&
    !isNaN(dueDate) &&
    new Date(dueDate) < new Date()
  );
};

const getHoursUntilDeadline = (dueDate) => {
  if (!dueDate || isNaN(dueDate)) return null;

  const now = new Date();
  const due = new Date(dueDate);
  const ms = due.getTime() - now.getTime();

  return ms / (1000 * 60 * 60);
};

const isApproachingDeadline = (
  dueDate,
  hoursThreshold = 24
) => {
  const hours = getHoursUntilDeadline(dueDate);
  return (
    hours !== null &&
    hours >= 0 &&
    hours <= hoursThreshold
  );
};

// ---------- CLI ----------
program
  .name("zodo")
  .description("Ultimate Kanban CLI");

// ===== ADD =====
program
  .command("add")
  .argument("<title...>")
  .option(
    "-p, --priority <level>",
    "HIGH, MEDIUM, LOW",
    "MEDIUM"
  )
  .option("-c, --category <name>")
  .option("-d, --due <date>")
  .option("-e, --estimate <hours>")
  .option("-D, --description <text>")
  .action((title, opts) => {
    const tasks = load();

    const priority = opts.priority.toUpperCase();

    if (!["HIGH", "MEDIUM", "LOW"].includes(priority)) {
      console.log(chalk.red("Invalid priority"));
      return;
    }

    const task = {
      id: crypto.randomUUID(),
      title: title.join(" "),
      description: opts.description || "",
      status: "todo",
      priority,
      category: opts.category || null,
      dueDate: parseDueDate(opts.due),
      estimatedHours: parseEstimate(opts.estimate),
      actualHours: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    tasks.push(task);

    save(tasks);

    console.log(
      chalk.green(`✔ Task created (${task.id.slice(-4)})`)
    );
  });

// ===== LIST =====
program
  .command("list")
  .option("-t, --table")
  .action((opts) => {
    const tasks = load();

    if (tasks.length === 0) {
      console.log(chalk.yellow("No tasks"));
      return;
    }

    for (const t of tasks) {
      const status = (t.status || "unknown").toUpperCase();

      const overdue = isOverdue(t.dueDate)
        ? chalk.red(" ⚠️ OVERDUE")
        : "";

      console.log(
        colorize(
          getStatusColor(t.status),
          `[${status}] `
        ) +
          colorize(
            getPriorityColor(t.priority),
            `[${t.priority || "LOW"}] `
          ) +
          `${t.title} ` +
          chalk.gray(`(${t.id.slice(-4)})`) +
          overdue
      );

      if (t.description) {
        console.log(chalk.dim(`  └─ ${t.description}`));
      }
    }
  });

// ===== DEADLINE =====
program
  .command("deadline")
  .option("-s, --sort <type>", "date/overdue", "date")
  .action((opts) => {
    const tasks = load();

    const withDeadline = tasks.filter(
      (t) => t.dueDate && !isNaN(t.dueDate)
    );

    if (withDeadline.length === 0) {
      console.log(chalk.yellow("No tasks with deadlines"));
      return;
    }

    let sorted = withDeadline.sort(
      (a, b) => a.dueDate - b.dueDate
    );

    if (opts.sort === "overdue") {
      const overdue = sorted.filter(
        (t) => isOverdue(t.dueDate)
      );
      const upcoming = sorted.filter(
        (t) => !isOverdue(t.dueDate)
      );

      sorted = [...overdue, ...upcoming];
    }

    for (const t of sorted) {
      const status = (t.status || "unknown").toUpperCase();
      const overdue = isOverdue(t.dueDate)
        ? chalk.red(" ⚠️ OVERDUE")
        : chalk.green(
            ` ✓ Due ${new Date(t.dueDate).toLocaleDateString()}`
          );

      console.log(
        colorize(
          getStatusColor(t.status),
          `[${status}] `
        ) +
          colorize(
            getPriorityColor(t.priority),
            `${getPrioritySymbol(t.priority)} `
          ) +
          `${t.title} ` +
          chalk.gray(`(${t.id.slice(-4)})`) +
          overdue
      );

      if (t.description) {
        console.log(chalk.dim(`  └─ ${t.description}`));
      }
    }
  });

// ===== NOTIFY =====
program
  .command("notify")
  .option("-h, --hours <num>", "Hours threshold", "24")
  .option("-n, --desktop", "Send desktop notifications")
  .action((opts) => {
    const tasks = load();
    const threshold = parseInt(opts.hours, 10);

    if (isNaN(threshold) || threshold < 0) {
      console.log(chalk.red("Hours must be a positive number"));
      return;
    }

    const approaching = tasks.filter((t) =>
      isApproachingDeadline(t.dueDate, threshold)
    );

    const overdue = approaching.filter((t) =>
      isOverdue(t.dueDate)
    );

    const imminent = approaching.filter(
      (t) => !isOverdue(t.dueDate)
    );

    if (overdue.length === 0 && imminent.length === 0) {
      console.log(chalk.green("✓ No urgent deadlines"));
      return;
    }

    if (overdue.length > 0) {
      console.log(
        boxen(
          chalk.red(
            `🚨 ${overdue.length} OVERDUE TASK${
              overdue.length > 1 ? "S" : ""
            }! 🚨`
          ),
          {
            padding: 1,
            margin: 1,
            borderStyle: "round",
            borderColor: "red",
          }
        )
      );

      if (opts.desktop) {
        const titles = overdue
          .map((t) => t.title)
          .slice(0, 3)
          .join("\n");
        const summary =
          overdue.length > 3
            ? `${titles}\n+${overdue.length - 3} more`
            : titles;

        sendDesktopNotification(
          `🚨 ${overdue.length} Overdue Task${
            overdue.length > 1 ? "s" : ""
          }!`,
          summary,
          "critical"
        );
      }

      for (const t of overdue) {
        const hours = getHoursUntilDeadline(t.dueDate);
        const daysAgo = Math.abs(Math.floor(hours / 24));

        console.log(
          chalk.red(
            `  ✖ ${t.title} (${t.id.slice(-4)}) - ${daysAgo} day${
              daysAgo > 1 ? "s" : ""
            } overdue`
          )
        );

        if (t.description) {
          console.log(chalk.dim(`     └─ ${t.description}`));
        }
      }

      console.log();
    }

    if (imminent.length > 0) {
      console.log(
        boxen(
          chalk.yellow(
            `⏰ ${imminent.length} DEADLINE IN ${threshold} HOUR${
              threshold > 1 ? "S" : ""
            }`
          ),
          {
            padding: 1,
            margin: 1,
            borderStyle: "round",
            borderColor: "yellow",
          }
        )
      );

      if (opts.desktop) {
        const titles = imminent
          .map((t) => t.title)
          .slice(0, 3)
          .join("\n");
        const summary =
          imminent.length > 3
            ? `${titles}\n+${imminent.length - 3} more`
            : titles;

        sendDesktopNotification(
          `⏰ ${imminent.length} Task${
            imminent.length > 1 ? "s" : ""
          } Due Soon`,
          summary,
          "normal"
        );
      }

      for (const t of imminent) {
        const hours = Math.floor(
          getHoursUntilDeadline(t.dueDate)
        );
        const mins = Math.round(
          (getHoursUntilDeadline(t.dueDate) % 1) * 60
        );

        console.log(
          colorize(
            getPriorityColor(t.priority),
            `  ${getPrioritySymbol(t.priority)} ${t.title} (${t.id.slice(
              -4
            )}) - ${hours}h ${mins}m left`
          )
        );

        if (t.description) {
          console.log(chalk.dim(`     └─ ${t.description}`));
        }
      }
    }
  });

// ===== MOVE =====
program
  .command("move")
  .argument("<id>")
  .argument("<status>")
  .action((id, status) => {
    const tasks = load();

    const task = resolveTask(tasks, id);

    const valid = ["todo", "doing", "done"];

    if (!valid.includes(status)) {
      console.log(
        chalk.red("Invalid status")
      );
      return;
    }

    task.status = status;
    task.updatedAt = Date.now();

    save(tasks);

    console.log(
      chalk.green(`✔ Task moved to ${status}`)
    );
  });

// ===== EDIT =====
program
  .command("edit")
  .argument("<id>")
  .option("-t, --title <text>")
  .option(
    "-p, --priority <level>",
    "HIGH, MEDIUM, LOW"
  )
  .option("-c, --category <name>")
  .option("-d, --due <date>")
  .option("-e, --estimate <hours>")
  .option("-D, --description <text>")
  .option("-s, --status <status>")
  .action((id, opts) => {
    const tasks = load();

    const task = resolveTask(tasks, id);

    if (opts.title) {
      task.title = opts.title;
    }

    if (opts.priority) {
      const priority = opts.priority.toUpperCase();

      if (!["HIGH", "MEDIUM", "LOW"].includes(priority)) {
        console.log(chalk.red("Invalid priority"));
        return;
      }

      task.priority = priority;
    }

    if (opts.category) {
      task.category = opts.category;
    }

    if (opts.due) {
      task.dueDate = parseDueDate(opts.due);
    }

    if (opts.estimate) {
      task.estimatedHours = parseEstimate(opts.estimate);
    }

    if (opts.description) {
      task.description = opts.description;
    }

    if (opts.status) {
      const valid = ["todo", "doing", "done"];

      if (!valid.includes(opts.status)) {
        console.log(
          chalk.red("Invalid status")
        );
        return;
      }

      task.status = opts.status;
    }

    task.updatedAt = Date.now();

    save(tasks);

    console.log(
      chalk.green(`✔ Task updated (${task.id.slice(-4)})`)
    );
  });

// ===== DELETE =====
program
  .command("delete")
  .argument("<id>")
  .option("-f, --force")
  .action((id, opts) => {
    const tasks = load();

    const task = resolveTask(tasks, id);

    if (!opts.force) {
      console.log(
        chalk.yellow(
          `Use --force to delete "${task.title}"`
        )
      );
      return;
    }

    const filtered = tasks.filter(
      (t) => t.id !== task.id
    );

    save(filtered);

    console.log(chalk.red("✖ Task deleted"));
  });

// ===== EXPORT =====
program
  .command("export")
  .option("-f, --format <type>", "json/csv", "json")
  .option("-o, --output <file>", "Output", "export.json")
  .action((opts) => {
    const tasks = load();

    if (opts.format === "csv") {
      const csv = [
        "ID,Title,Status,Priority,Category,DueDate,EstimatedHours,Description",

        ...tasks.map(
          (t) =>
            `"${escapeCSV(t.id)}",` +
            `"${escapeCSV(t.title)}",` +
            `"${escapeCSV(t.status)}",` +
            `"${escapeCSV(t.priority)}",` +
            `"${escapeCSV(t.category)}",` +
            `"${escapeCSV(formatDate(t.dueDate))}",` +
            `"${escapeCSV(t.estimatedHours)}",` +
            `"${escapeCSV(t.description)}"`
        ),
      ].join("\n");

      fs.writeFileSync(opts.output, csv);
    } else {
      fs.writeFileSync(
        opts.output,
        JSON.stringify(tasks, null, 2)
      );
    }

    console.log(
      chalk.green(
        `✔ Exported ${tasks.length} tasks`
      )
    );
  });

// ===== IMPORT =====
program
  .command("import")
  .argument("<file>")
  .action((file) => {
    try {
      const content = fs.readFileSync(file, "utf-8");

      const imported = JSON.parse(content);

      if (!Array.isArray(imported)) {
        console.log(chalk.red("Invalid file"));
        return;
      }

      const valid = imported.every(
        (t) =>
          typeof t === "object" &&
          typeof t.title === "string"
      );

      if (!valid) {
        console.log(
          chalk.red("Invalid task schema")
        );
        return;
      }

      const tasks = load();

      for (const task of imported) {
        task.id = crypto.randomUUID();
        task.createdAt = Date.now();
        task.updatedAt = Date.now();

        tasks.push(task);
      }

      save(tasks);

      console.log(
        chalk.green(
          `✔ Imported ${imported.length} tasks`
        )
      );
    } catch (e) {
      console.log(
        chalk.red(`Import failed: ${e.message}`)
      );
    }
  });

// ===== CLEAR =====
program
  .command("clear")
  .option("-a, --all")
  .option("-f, --force")
  .action((opts) => {
    if (!opts.force) {
      console.log(
        chalk.yellow(
          "Use --force to confirm clear"
        )
      );
      return;
    }

    if (opts.all) {
      save([]);
      saveArchive([]);

      console.log(
        chalk.red("✖ All tasks cleared")
      );
    } else {
      const tasks = load();

      const remaining = tasks.filter(
        (t) => t.status !== "done"
      );

      save(remaining);

      console.log(
        chalk.green("✔ Cleared completed tasks")
      );
    }
  });

// ===== SEARCH =====
program
  .command("search")
  .argument("<query>")
  .option("-t, --type <type>", "Filter by type: title/desc/all", "all")
  .action((query, opts) => {
    const tasks = load();
    const q = query.toLowerCase();

    const results = tasks.filter((t) => {
      if (opts.type === "title") {
        return t.title.toLowerCase().includes(q);
      }
      if (opts.type === "desc") {
        return (t.description || "").toLowerCase().includes(q);
      }

      return (
        t.title.toLowerCase().includes(q) ||
        (t.description || "").toLowerCase().includes(q) ||
        (t.category || "").toLowerCase().includes(q)
      );
    });

    if (results.length === 0) {
      console.log(chalk.yellow("No tasks found"));
      return;
    }

    console.log(chalk.cyan(`Found ${results.length} task(s):\n`));

    for (const t of results) {
      const status = (t.status || "unknown").toUpperCase();
      const overdue = isOverdue(t.dueDate)
        ? chalk.red(" ⚠️ OVERDUE")
        : "";

      console.log(
        colorize(
          getStatusColor(t.status),
          `[${status}] `
        ) +
          colorize(
            getPriorityColor(t.priority),
            `${getPrioritySymbol(t.priority)} `
          ) +
          `${t.title} ` +
          chalk.gray(`(${t.id.slice(-4)})`) +
          (t.category ? chalk.blue(` #${t.category}`) : "") +
          overdue
      );

      if (t.description) {
        console.log(chalk.dim(`  └─ ${t.description}`));
      }
    }
  });

// ===== STATS =====
program
  .command("stats")
  .action(() => {
    const tasks = load();

    if (tasks.length === 0) {
      console.log(chalk.yellow("No tasks to analyze"));
      return;
    }

    const stats = {
      total: tasks.length,
      todo: tasks.filter((t) => t.status === "todo").length,
      doing: tasks.filter((t) => t.status === "doing").length,
      done: tasks.filter((t) => t.status === "done").length,
      high: tasks.filter((t) => t.priority === "HIGH").length,
      medium: tasks.filter((t) => t.priority === "MEDIUM").length,
      low: tasks.filter((t) => t.priority === "LOW").length,
      overdue: tasks.filter((t) => isOverdue(t.dueDate)).length,
      withDeadline: tasks.filter(
        (t) => t.dueDate && !isNaN(t.dueDate)
      ).length,
      totalEstimated: tasks.reduce(
        (sum, t) => sum + (t.estimatedHours || 0),
        0
      ),
      totalActual: tasks.reduce(
        (sum, t) => sum + (t.actualHours || 0),
        0
      ),
    };

    const completion =
      stats.total > 0 ?
      Math.round((stats.done / stats.total) * 100) : 0;

    console.log(
      boxen(
        chalk.cyan("📊 TASK STATISTICS"),
        {
          padding: 1,
          borderStyle: "round",
          borderColor: "cyan",
        }
      )
    );

    console.log(`
${chalk.bold("Overview:")}
  Total: ${chalk.white(stats.total)} tasks
  Completed: ${chalk.green(`${stats.done}`)} (${completion}%)
  ${chalk.yellow("In Progress:")} ${stats.doing}
  ${chalk.yellow("To Do:")} ${stats.todo}

${chalk.bold("By Priority:")}
  ${chalk.red("🔴 High:")} ${stats.high}
  ${chalk.yellow("🟡 Medium:")} ${stats.medium}
  ${chalk.cyan("🟢 Low:")} ${stats.low}

${chalk.bold("Deadlines:")}
  With deadlines: ${stats.withDeadline}
  ${chalk.red("Overdue:")} ${stats.overdue}

${chalk.bold("Time Tracking:")}
  Estimated hours: ${stats.totalEstimated}h
  Actual hours: ${stats.totalActual}h
    `);
  });

// ===== BOARD =====
program
  .command("board")
  .option("-c, --compact")
  .action((opts) => {
    const tasks = load();

    const board = {
      todo: tasks.filter((t) => t.status === "todo"),
      doing: tasks.filter((t) => t.status === "doing"),
      done: tasks.filter((t) => t.status === "done"),
    };

    console.log();
    console.log(
      chalk.bold(chalk.yellow("📋 TODO")) +
        chalk.gray(` (${board.todo.length})`) +
        "     " +
        chalk.bold(chalk.blue("🔵 DOING")) +
        chalk.gray(` (${board.doing.length})`) +
        "     " +
        chalk.bold(chalk.green("✅ DONE")) +
        chalk.gray(` (${board.done.length})`)
    );
    console.log(chalk.gray("─".repeat(80)));

    const maxRows = Math.max(
      board.todo.length,
      board.doing.length,
      board.done.length
    );

    for (let i = 0; i < maxRows; i++) {
      const todo = board.todo[i];
      const doing = board.doing[i];
      const done = board.done[i];

      const todoStr = todo
        ? `${getPrioritySymbol(todo.priority)} ${todo.title.slice(0, 15)}`
        : "";
      const doingStr = doing
        ? `${getPrioritySymbol(doing.priority)} ${doing.title.slice(0, 15)}`
        : "";
      const doneStr = done
        ? `✓ ${done.title.slice(0, 15)}`
        : "";

      const todoCol = chalk.yellow(
        todoStr.padEnd(20)
      );
      const doingCol = chalk.blue(doingStr.padEnd(20));
      const doneCol = chalk.green(doneStr.padEnd(20));

      console.log(todoCol + doingCol + doneCol);
    }

    console.log();
  });

// ===== VIEW =====
program
  .command("view")
  .argument("<id>")
  .action((id) => {
    const tasks = load();
    const task = resolveTask(tasks, id);

    console.log();
    console.log(
      boxen(
        chalk.bold(chalk.cyan(`📌 ${task.title}`)),
        {
          padding: 1,
          borderStyle: "round",
          borderColor: "cyan",
        }
      )
    );

    console.log(
      chalk.bold("Status:") +
        " " +
        colorize(getStatusColor(task.status),
          task.status.toUpperCase()
        )
    );
    console.log(
      chalk.bold("Priority:") +
        " " +
        colorize(
          getPriorityColor(task.priority),
          `${getPrioritySymbol(task.priority)} ${
            task.priority || "LOW"
          }`
        )
    );

    if (task.category) {
      console.log(chalk.bold("Category:") + " " + chalk.blue(task.category));
    }

    if (task.description) {
      console.log(chalk.bold("Description:"));
      console.log(chalk.dim(`  ${task.description}`));
    }

    if (task.dueDate) {
      const overdue = isOverdue(task.dueDate);
      console.log(
        chalk.bold("Due Date:") +
          " " +
          (overdue
            ? chalk.red(formatDate(task.dueDate) + " (OVERDUE)")
            : formatDate(task.dueDate))
      );
    }

    if (task.estimatedHours) {
      console.log(
        chalk.bold("Estimated:") +
          " " +
          chalk.yellow(`${task.estimatedHours}h`)
      );
    }

    if (task.actualHours) {
      console.log(
        chalk.bold("Actual:") +
          " " +
          chalk.green(`${task.actualHours}h`)
      );
    }

    console.log(chalk.bold("ID:") + " " + chalk.gray(task.id));
    console.log(
      chalk.bold("Created:") + " " + chalk.gray(formatDate(task.createdAt))
    );
    console.log(
      chalk.bold("Updated:") + " " + chalk.gray(formatDate(task.updatedAt))
    );
    console.log();
  });

// ===== TRACK =====
program
  .command("track")
  .argument("<id>")
  .argument("<hours>")
  .option("-a, --add", "Add to existing hours (default: set)")
  .action((id, hours, opts) => {
    const tasks = load();
    const task = resolveTask(tasks, id);

    const num = parseFloat(hours);

    if (isNaN(num) || num < 0) {
      console.log(chalk.red("Hours must be a positive number"));
      return;
    }

    if (opts.add) {
      task.actualHours = (task.actualHours || 0) + num;
      console.log(
        chalk.green(
          `✔ Added ${num}h (total: ${task.actualHours}h)`
        )
      );
    } else {
      task.actualHours = num;
      console.log(
        chalk.green(
          `✔ Set actual hours to ${num}h`
        )
      );
    }

    task.updatedAt = Date.now();
    save(tasks);
  });

// ===== FILTER =====
program
  .command("filter")
  .option("-s, --status <status>", "Filter by status: todo/doing/done")
  .option("-p, --priority <level>", "Filter by priority: HIGH/MEDIUM/LOW")
  .option("-c, --category <name>", "Filter by category")
  .action((opts) => {
    const tasks = load();

    let filtered = tasks;

    if (opts.status) {
      filtered = filtered.filter(
        (t) => t.status === opts.status.toLowerCase()
      );
    }

    if (opts.priority) {
      filtered = filtered.filter(
        (t) => t.priority === opts.priority.toUpperCase()
      );
    }

    if (opts.category) {
      filtered = filtered.filter(
        (t) => (t.category || "").toLowerCase() ===
          opts.category.toLowerCase()
      );
    }

    if (filtered.length === 0) {
      console.log(chalk.yellow("No tasks match filters"));
      return;
    }

    console.log(chalk.cyan(`Found ${filtered.length} task(s):\n`));

    for (const t of filtered) {
      const status = (t.status || "unknown").toUpperCase();
      const overdue = isOverdue(t.dueDate)
        ? chalk.red(" ⚠️ OVERDUE")
        : "";

      console.log(
        colorize(
          getStatusColor(t.status),
          `[${status}] `
        ) +
          colorize(
            getPriorityColor(t.priority),
            `${getPrioritySymbol(t.priority)} `
          ) +
          `${t.title} ` +
          chalk.gray(`(${t.id.slice(-4)})`) +
          (t.category ? chalk.blue(` #${t.category}`) : "") +
          overdue
      );

      if (t.description) {
        console.log(chalk.dim(`  └─ ${t.description}`));
      }
    }
  });

// ===== TODAY =====
program
  .command("today")
  .action(() => {
    const tasks = load();
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const today = tasks.filter((t) => {
      if (!t.dueDate || isNaN(t.dueDate)) return false;

      const due = new Date(t.dueDate);
      due.setHours(0, 0, 0, 0);

      return due.getTime() === now.getTime();
    });

    const active = tasks.filter((t) => t.status !== "done");

    if (today.length === 0 && active.length === 0) {
      console.log(chalk.green("✓ Nothing on your plate today!"));
      return;
    }

    if (today.length > 0) {
      console.log(
        boxen(chalk.cyan("📅 DUE TODAY"), {
          padding: 1,
          borderStyle: "round",
          borderColor: "cyan",
        })
      );

      for (const t of today) {
        console.log(
          colorize(
            getStatusColor(t.status),
            `[${t.status.toUpperCase()}] `
          ) +
            colorize(
              getPriorityColor(t.priority),
              `${getPrioritySymbol(t.priority)} `
            ) +
            `${t.title} ` +
            chalk.gray(`(${t.id.slice(-4)})`)
        );

        if (t.description) {
          console.log(chalk.dim(`  └─ ${t.description}`));
        }
      }

      console.log();
    }

    if (active.length > 0) {
      console.log(
        boxen(chalk.blue("🔵 IN PROGRESS"), {
          padding: 1,
          borderStyle: "round",
          borderColor: "blue",
        })
      );

      for (const t of active.filter((t) => t.status === "doing")) {
        console.log(
          colorize(
            getPriorityColor(t.priority),
            `${getPrioritySymbol(t.priority)} ${t.title}`
          ) +
            chalk.gray(` (${t.id.slice(-4)})`)
        );
      }

      console.log();
    }
  });

// ===== UPCOMING =====
program
  .command("upcoming")
  .option("-d, --days <num>", "Days ahead", "7")
  .action((opts) => {
    const tasks = load();
    const days = parseInt(opts.days, 10);

    if (isNaN(days) || days < 0) {
      console.log(chalk.red("Days must be positive"));
      return;
    }

    const now = new Date();
    const future = new Date(now);
    future.setDate(future.getDate() + days);

    const upcoming = tasks.filter((t) => {
      if (!t.dueDate || isNaN(t.dueDate) || t.status === "done") {
        return false;
      }

      const due = new Date(t.dueDate);
      return due > now && due <= future;
    });

    if (upcoming.length === 0) {
      console.log(
        chalk.green(`✓ No deadlines in next ${days} days`)
      );
      return;
    }

    upcoming.sort((a, b) => a.dueDate - b.dueDate);

    console.log(
      boxen(chalk.yellow(`⏰ NEXT ${days} DAYS (${upcoming.length})`), {
        padding: 1,
        borderStyle: "round",
        borderColor: "yellow",
      })
    );

    for (const t of upcoming) {
      const due = new Date(t.dueDate);
      const daysUntil = Math.ceil(
        (due - now) / (1000 * 60 * 60 * 24)
      );

      console.log(
        colorize(
          getStatusColor(t.status),
          `[${t.status.toUpperCase()}] `
        ) +
          colorize(
            getPriorityColor(t.priority),
            `${getPrioritySymbol(t.priority)} `
          ) +
          `${t.title} ` +
          chalk.gray(`(${daysUntil}d)`)
      );

      if (t.description) {
        console.log(chalk.dim(`  └─ ${t.description}`));
      }
    }

    console.log();
  });

// ===== OVERDUE =====
program
  .command("overdue")
  .action(() => {
    const tasks = load();

    const overdue = tasks.filter(
      (t) => t.status !== "done" && isOverdue(t.dueDate)
    );

    if (overdue.length === 0) {
      console.log(chalk.green("✓ No overdue tasks"));
      return;
    }

    overdue.sort((a, b) => a.dueDate - b.dueDate);

    console.log(
      boxen(chalk.red(`🚨 ${overdue.length} OVERDUE TASK${overdue.length > 1 ? "S" : ""}`), {
        padding: 1,
        borderStyle: "round",
        borderColor: "red",
      })
    );

    for (const t of overdue) {
      const hours = getHoursUntilDeadline(t.dueDate);
      const daysAgo = Math.abs(Math.floor(hours / 24));

      console.log(
        chalk.red(
          `[${t.status.toUpperCase()}] ${getPrioritySymbol(t.priority)} ${
            t.title
          } - ${daysAgo}d overdue`
        ) + chalk.gray(` (${t.id.slice(-4)})`)
      );

      if (t.description) {
        console.log(chalk.dim(`  └─ ${t.description}`));
      }
    }

    console.log();
  });

// ===== DONE =====
program
  .command("done")
  .argument("<id>")
  .option("-t, --time <hours>", "Log hours spent")
  .action((id, opts) => {
    const tasks = load();
    const task = resolveTask(tasks, id);

    task.status = "done";
    task.updatedAt = Date.now();

    if (opts.time) {
      const hours = parseFloat(opts.time);

      if (isNaN(hours) || hours < 0) {
        console.log(chalk.red("Hours must be positive"));
        return;
      }

      task.actualHours = (task.actualHours || 0) + hours;
    }

    save(tasks);

    console.log(
      chalk.green(
        `✔ Task completed${
          opts.time ? ` (${opts.time}h logged)` : ""
        }`
      )
    );
  });

// ===== DUPLICATE =====
program
  .command("duplicate")
  .argument("<id>")
  .action((id) => {
    const tasks = load();
    const task = resolveTask(tasks, id);

    const newTask = {
      ...task,
      id: crypto.randomUUID(),
      status: "todo",
      actualHours: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      title: `${task.title} (copy)`,
    };

    tasks.push(newTask);
    save(tasks);

    console.log(
      chalk.green(
        `✔ Task duplicated (${newTask.id.slice(-4)})`
      )
    );
  });

// ===== ARCHIVE =====
program
  .command("archive")
  .argument("<id>")
  .action((id) => {
    const tasks = load();
    const task = resolveTask(tasks, id);
    const archived = loadArchive();

    archived.push(task);
    saveArchive(archived);

    const remaining = tasks.filter((t) => t.id !== task.id);
    save(remaining);

    console.log(chalk.green(`✔ Task archived`));
  });

// ===== RESTORE =====
program
  .command("restore")
  .argument("<id>")
  .action((id) => {
    const archived = loadArchive();

    if (id.length < 4) {
      console.log(chalk.red("Use at least 4 chars of ID"));
      return;
    }

    const matches = archived.filter(
      (t) => t.id === id || t.id.endsWith(id)
    );

    if (matches.length === 0) {
      console.log(chalk.red("Task not found in archive"));
      return;
    }

    if (matches.length > 1) {
      console.log(chalk.red("Ambiguous ID"));
      console.log(
        chalk.yellow(
          matches
            .map((t) => `${t.title} (${t.id})`)
            .join("\n")
        )
      );
      return;
    }

    const task = matches[0];
    const tasks = load();

    tasks.push(task);
    save(tasks);

    const remaining = archived.filter((t) => t.id !== task.id);
    saveArchive(remaining);

    console.log(chalk.green(`✔ Task restored`));
  });

// ===== SORT =====
program
  .command("sort")
  .option("-b, --by <field>", "Sort by: priority/due/status/created", "priority")
  .option("-r, --reverse", "Reverse order")
  .action((opts) => {
    const tasks = load();

    let sorted = [...tasks];

    switch (opts.by) {
      case "priority":
        const priority_order = { HIGH: 0, MEDIUM: 1, LOW: 2 };
        sorted.sort(
          (a, b) =>
            (priority_order[a.priority] || 3) -
            (priority_order[b.priority] || 3)
        );
        break;
      case "due":
        sorted.sort((a, b) => {
          const aDate = a.dueDate || Infinity;
          const bDate = b.dueDate || Infinity;
          return aDate - bDate;
        });
        break;
      case "status":
        const status_order = { todo: 0, doing: 1, done: 2 };
        sorted.sort(
          (a, b) =>
            (status_order[a.status] || 3) -
            (status_order[b.status] || 3)
        );
        break;
      case "created":
        sorted.sort((a, b) => a.createdAt - b.createdAt);
        break;
      default:
        console.log(chalk.red("Invalid sort field"));
        return;
    }

    if (opts.reverse) {
      sorted.reverse();
    }

    console.log(
      chalk.cyan(
        `Sorted by ${opts.by}${opts.reverse ? " (reversed)" : ""}\n`
      )
    );

    for (const t of sorted) {
      const status = (t.status || "unknown").toUpperCase();
      const overdue = isOverdue(t.dueDate)
        ? chalk.red(" ⚠️ OVERDUE")
        : "";

      console.log(
        colorize(
          getStatusColor(t.status),
          `[${status}] `
        ) +
          colorize(
            getPriorityColor(t.priority),
            `${getPrioritySymbol(t.priority)} `
          ) +
          `${t.title} ` +
          chalk.gray(`(${t.id.slice(-4)})`) +
          overdue
      );

      if (t.description) {
        console.log(chalk.dim(`  └─ ${t.description}`));
      }
    }
  });

// ===== TAGS =====
program
  .command("tags")
  .action(() => {
    const tasks = load();

    const categories = new Set();
    tasks.forEach((t) => {
      if (t.category) {
        categories.add(t.category);
      }
    });

    if (categories.size === 0) {
      console.log(chalk.yellow("No categories used"));
      return;
    }

    console.log(chalk.cyan(`📌 CATEGORIES (${categories.size}):\n`));

    Array.from(categories)
      .sort()
      .forEach((cat) => {
        const count = tasks.filter(
          (t) =>
            t.category === cat && t.status !== "done"
        ).length;
        const done = tasks.filter(
          (t) => t.category === cat && t.status === "done"
        ).length;

        console.log(
          chalk.blue(`#${cat}`) +
            chalk.gray(
              ` → ${count} active${done ? `, ${done} done` : ""}`
            )
        );
      });
  });

// ===== WORKLOAD =====
program
  .command("workload")
  .action(() => {
    const tasks = load();
    const active = tasks.filter((t) => t.status !== "done");

    const workload = {};
    active.forEach((t) => {
      const cat = t.category || "Uncategorized";
      if (!workload[cat]) {
        workload[cat] = {
          count: 0,
          estimated: 0,
          actual: 0,
          tasks: [],
        };
      }

      workload[cat].count++;
      workload[cat].estimated += t.estimatedHours || 0;
      workload[cat].actual += t.actualHours || 0;
      workload[cat].tasks.push(t);
    });

    const sorted = Object.entries(workload).sort(
      (a, b) => b[1].estimated - a[1].estimated
    );

    console.log(
      boxen(chalk.cyan("📊 WORKLOAD BY CATEGORY"), {
        padding: 1,
        borderStyle: "round",
        borderColor: "cyan",
      })
    );

    for (const [cat, data] of sorted) {
      const bar =
        "█".repeat(Math.min(data.estimated, 50)) +
        "░".repeat(Math.max(0, 30 - data.estimated));

      console.log(chalk.blue(`\n${cat}:`));
      console.log(
        `  Tasks: ${data.count} | Est: ${data.estimated}h | Done: ${data.actual}h`
      );
      console.log(chalk.yellow(`  ${bar}`));
    }

    console.log();
  });

// ===== NOTES =====
program
  .command("notes")
  .argument("<id>")
  .option("-a, --add <text>", "Add a note")
  .option("-l, --list", "List all notes")
  .action((id, opts) => {
    const tasks = load();
    const task = resolveTask(tasks, id);

    if (!task.notes) {
      task.notes = [];
    }

    if (opts.add) {
      task.notes.push({
        text: opts.add,
        created: new Date().toISOString(),
      });

      task.updatedAt = Date.now();
      save(tasks);

      console.log(chalk.green("✔ Note added"));
    } else if (opts.list || !opts.add) {
      if (task.notes.length === 0) {
        console.log(chalk.yellow("No notes"));
        return;
      }

      console.log(chalk.cyan(`📝 Notes for "${task.title}":\n`));

      task.notes.forEach((note, idx) => {
        console.log(
          chalk.gray(`${idx + 1}. ${new Date(note.created).toLocaleDateString()}`)
        );
        console.log(chalk.white(`   ${note.text}\n`));
      });
    }
  });

// ===== ESTIMATE =====
program
  .command("estimate")
  .option("-c, --category <name>", "Filter by category")
  .action((opts) => {
    const tasks = load();

    let filtered = tasks.filter((t) => t.status !== "done");

    if (opts.category) {
      filtered = filtered.filter(
        (t) =>
          (t.category || "").toLowerCase() ===
          opts.category.toLowerCase()
      );
    }

    const totalEstimated = filtered.reduce(
      (sum, t) => sum + (t.estimatedHours || 0),
      0
    );
    const totalActual = filtered.reduce(
      (sum, t) => sum + (t.actualHours || 0),
      0
    );

    const completed = tasks.filter(
      (t) => t.status === "done"
    );
    const completedEst = completed.reduce(
      (sum, t) => sum + (t.estimatedHours || 0),
      0
    );
    const completedActual = completed.reduce(
      (sum, t) => sum + (t.actualHours || 0),
      0
    );

    const variance =
      completedEst > 0
        ? (
            ((completedActual - completedEst) /
              completedEst) *
            100
          ).toFixed(1)
        : 0;

    console.log(
      boxen(chalk.cyan("⏱️ TIME ESTIMATION ANALYSIS"), {
        padding: 1,
        borderStyle: "round",
        borderColor: "cyan",
      })
    );

    console.log(
      chalk.bold("\nActive Tasks:") +
        `\n  Estimated: ${totalEstimated}h\n  Actual: ${totalActual}h`
    );

    console.log(
      chalk.bold("\nCompleted Tasks:") +
        `\n  Estimated: ${completedEst}h\n  Actual: ${completedActual}h\n  Variance: ${variance}% ${
          variance > 0
            ? chalk.red("(slower)")
            : chalk.green("(faster)")
        }`
    );

    const accuracy =
      completedEst > 0
        ? (
            (Math.min(completedEst, completedActual) /
              Math.max(completedEst, completedActual)) *
            100
          ).toFixed(1)
        : 0;

    console.log(
      chalk.bold("\nEstimation Accuracy:") +
        ` ${accuracy}%`
    );
    console.log();
  });

// ===== BACKLOG =====
program
  .command("backlog")
  .action(() => {
    const tasks = load();

    const backlog = tasks.filter(
      (t) =>
        t.status === "todo" &&
        (!t.dueDate || isNaN(t.dueDate))
    );

    if (backlog.length === 0) {
      console.log(chalk.green("✓ Backlog is empty!"));
      return;
    }

    console.log(
      boxen(
        chalk.yellow(`📋 BACKLOG (${backlog.length} unscheduled)`),
        {
          padding: 1,
          borderStyle: "round",
          borderColor: "yellow",
        }
      )
    );

    backlog.sort((a, b) => {
      const priority_order = {
        HIGH: 0,
        MEDIUM: 1,
        LOW: 2,
      };
      return (
        (priority_order[a.priority] || 3) -
        (priority_order[b.priority] || 3)
      );
    });

    for (const t of backlog) {
      console.log(
        colorize(
          getPriorityColor(t.priority),
          `${getPrioritySymbol(t.priority)} ${t.title}`
        ) +
          chalk.gray(` (${t.id.slice(-4)})`) +
          (t.category ? chalk.blue(` #${t.category}`) : "")
      );

      if (t.description) {
        console.log(chalk.dim(`  └─ ${t.description}`));
      }
    }

    console.log();
  });

// ===== PRIORITY =====
program
  .command("priority <level>")
  .action((level) => {
    const tasks = load();

    const valid = ["high", "medium", "low"];
    if (!valid.includes(level.toLowerCase())) {
      console.log(
        chalk.red("Priority must be: high, medium, or low")
      );
      return;
    }

    const priority = level.toUpperCase();
    const filtered = tasks.filter(
      (t) => t.priority === priority && t.status !== "done"
    );

    if (filtered.length === 0) {
      console.log(chalk.green(`No ${level.toLowerCase()} priority tasks`));
      return;
    }

    console.log(
      chalk.cyan(
        `\n${getPrioritySymbol(priority)} ${filtered.length} ${priority} PRIORITY TASK${
          filtered.length > 1 ? "S" : ""
        }\n`
      )
    );

    for (const t of filtered) {
      const status = (t.status || "unknown").toUpperCase();
      const overdue = isOverdue(t.dueDate)
        ? chalk.red(" ⚠️ OVERDUE")
        : "";

      console.log(
        colorize(
          getStatusColor(t.status),
          `[${status}] `
        ) +
          `${t.title} ` +
          chalk.gray(`(${t.id.slice(-4)})`) +
          overdue
      );

      if (t.description) {
        console.log(chalk.dim(`  └─ ${t.description}`));
      }
    }
  });

// ===== BULK =====
program
  .command("bulk")
  .argument("<action>", "Action: move/delete/archive")
  .option("-s, --status <status>", "Filter by status")
  .option("-p, --priority <level>", "Filter by priority")
  .option("-c, --category <name>", "Filter by category")
  .option("-f, --force", "Skip confirmation")
  .action((action, opts) => {
    const tasks = load();

    let filtered = tasks;

    if (opts.status) {
      filtered = filtered.filter(
        (t) => t.status === opts.status.toLowerCase()
      );
    }

    if (opts.priority) {
      filtered = filtered.filter(
        (t) => t.priority === opts.priority.toUpperCase()
      );
    }

    if (opts.category) {
      filtered = filtered.filter(
        (t) =>
          (t.category || "").toLowerCase() ===
          opts.category.toLowerCase()
      );
    }

    if (filtered.length === 0) {
      console.log(chalk.yellow("No tasks match filters"));
      return;
    }

    if (!opts.force) {
      console.log(
        chalk.yellow(
          `This will ${action} ${filtered.length} task(s)`
        )
      );
      console.log(chalk.yellow("Use --force to confirm"));
      return;
    }

    if (action === "move") {
      console.log(
        chalk.yellow("specify target status: bulk move doing -s todo")
      );
      return;
    }

    if (action === "delete") {
      const remaining = tasks.filter(
        (t) => !filtered.find((f) => f.id === t.id)
      );

      save(remaining);
      console.log(
        chalk.red(`✖ Deleted ${filtered.length} task(s)`)
      );
    }

    if (action === "archive") {
      const archived = loadArchive();
      archived.push(...filtered);
      saveArchive(archived);

      const remaining = tasks.filter(
        (t) => !filtered.find((f) => f.id === t.id)
      );

      save(remaining);
      console.log(
        chalk.green(`✔ Archived ${filtered.length} task(s)`)
      );
    }
  });

// ===== ASSIGN =====
program
  .command("assign")
  .argument("<id>")
  .argument("<assignee>")
  .action((id, assignee) => {
    const tasks = load();
    const task = resolveTask(tasks, id);

    task.assignee = assignee;
    task.updatedAt = Date.now();
    save(tasks);

    console.log(chalk.green(`✔ Assigned to ${assignee}`));
  });

// ---------- START ----------
if (process.argv.length <= 2) {
  figlet("ZODO", (err, data) => {
    if (!err) {
      console.log(chalk.cyan(data));
    }

    program.parse(process.argv);
  });
} else {
  program.parse(process.argv);
}
// A local stand-in for the JIRA REST endpoints Tasks uses (src-tauri/src/task_jira.rs), to
// try adding JIRA issues without a JIRA server. Development only: it keeps its issues in
// memory and listens on the loopback interface.
//
//   node scripts/jira-mock.mjs [--port 8089] [--delay 0]
//
// Comments and worklogs a Done adds are printed here. In Mozaik (Settings → Tasks) connect JIRA with origin http://127.0.0.1:8089 and any token
// (the token "bad" is refused with 401). Every issue is the user's; those not Done are open.
// The search understands only the JQL Mozaik sends: its assigned-issues filter, `text ~`,
// `issuekey = "KEY"` and `issuekey in (…)` (an unknown key fails the query, as JIRA does).
// Commands typed here change the server's copy, as another JIRA user would: `touch KEY`, `move KEY STATUS`, `add SUMMARY`, `remove KEY`,
// `fail on|off`, `list`.

import { createServer } from "node:http";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] !== undefined
    ? Number(args[index + 1])
    : fallback;
};
const PORT = option("port", 8089);
const DELAY = option("delay", 0);
const BOARD_ID = 1;
const ORIGIN = `http://127.0.0.1:${PORT}`;

const statuses = [
  { id: "1", name: "To Do", category: "new" },
  { id: "10000", name: "Backlog", category: "new" },
  { id: "3", name: "In Progress", category: "indeterminate" },
  { id: "10001", name: "In Review", category: "indeterminate" },
  { id: "10002", name: "Done", category: "done" },
];
const columns = [
  { name: "To Do", statuses: ["1", "10000"] },
  { name: "In Progress", statuses: ["3"] },
  { name: "In Review", statuses: ["10001"] },
  { name: "Done", statuses: ["10002"] },
];
const priorities = [
  { id: "1", name: "Highest" },
  { id: "2", name: "High" },
  { id: "3", name: "Medium" },
  { id: "4", name: "Low" },
  { id: "5", name: "Lowest" },
];
// Which statuses each status may go to; In Review → To Do is left out so a refused move can
// be tried.
const workflow = {
  1: ["3", "10002"],
  10000: ["1", "3"],
  3: ["1", "10001", "10002"],
  10001: ["3", "10002"],
  10002: ["1", "3"],
};

// The one issue the server starts with: about debug-playground's crasher, with a short
// text and then a long Markdown description inside {noformat}.
const description = `crasher hedefi argümansız çalıştırılınca SIGSEGV ile çöküyor. Ayrıntılar aşağıda.

Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. 

/home/tester/workspace/debug-playground/build/gcc-debug/_deps/googletest-src/googletest/include/gtest/internal/very_long_directory_name_without_any_break/very_long_directory_name_without_any_break/very_long_directory_name_without_any_break/very_long_directory_name_without_any_break/very_long_directory_name_without_any_break/very_long_directory_name_without_any_break/crasher.cpp

https://example.com/browse/MOZ-1?filter=abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789

KesintisizUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelime

{noformat}
# crasher: sumList listenin sonunda çöküyor

## Özet

\`debug-playground\` içindeki \`crasher\` hedefi varsayılan argümanla (\`null\`) çalıştırıldığında
toplamı yazdırmadan **SIGSEGV** alıyor. Sorun \`src/crasher.cpp\` içindeki \`sumList\`
fonksiyonunda.

## Yeniden üretme

1. \`gcc-debug\` preset'i ile configure edin.
2. \`crasher\` hedefini build edin.
3. Argüman vermeden çalıştırın.

\`\`\`bash
cmake --preset gcc-debug
cmake --build build/gcc-debug --target crasher
./build/gcc-debug/crasher
\`\`\`

## Beklenen ve gerçekleşen

| Durum       | Çıktı                                  |
| ----------- | -------------------------------------- |
| Beklenen    | \`Crashing with: null\` ve ardından \`6\`  |
| Gerçekleşen | \`Crashing with: null\` ve ardından çökme |

## İnceleme

\`\`\`cpp
int sumList(const Node* node) {
    int a;
    int sum = 0;
    while (true) {
        sum += node->value; // node nullptr olunca çöküyor
        node = node->next;
    }
    return sum;
}
\`\`\`

- \`while (true)\` döngüsünün bir çıkış koşulu yok.
- Son düğümde \`node->next\` değeri \`nullptr\` olduğu için bir sonraki adım geçersiz erişim.
- \`int a;\` kullanılmıyor; derleyici uyarısı üretmeli.
- Döngüden sonraki \`return sum;\` satırına hiç ulaşılmıyor.

## Önerilen çözüm

- [ ] Döngü koşulunu \`node != nullptr\` yapın.
- [ ] Kullanılmayan \`a\` değişkenini silin.
- [ ] Boş liste (\`sumList(nullptr)\`) için \`0\` döndüğünü doğrulayın.

## Kabul kriterleri

- \`crasher\` argümansız çalıştığında \`6\` yazdırıp \`0\` ile çıkıyor.
- \`divide\`, \`abort\` ve \`throw\` senaryoları aynı kalıyor; bunlar bilerek çöküyor.
- \`-Wall -Wextra\` ile \`sumList\` için uyarı çıkmıyor.

> Not: Call Stack ve değişkenleri görmek için hedefi Run and Debug ile başlatın.

## Uzun satırlar

Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. 

Kesintisiz yol: /home/tester/workspace/debug-playground/build/gcc-debug/_deps/googletest-src/googletest/include/gtest/internal/very_long_directory_name_without_any_break/very_long_directory_name_without_any_break/very_long_directory_name_without_any_break/very_long_directory_name_without_any_break/very_long_directory_name_without_any_break/very_long_directory_name_without_any_break/crasher.cpp

Kesintisiz adres: https://example.com/browse/MOZ-1?filter=abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789abcdefghij0123456789

Satır içi kod: \`KesintisizUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelime\`

- Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. 
- [ ] KesintisizUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelimeUzunKelime

> Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. 

| Uzun sütun başlığı 1 | Uzun sütun başlığı 2 | Uzun sütun başlığı 3 | Uzun sütun başlığı 4 | Uzun sütun başlığı 5 | Uzun sütun başlığı 6 | Uzun sütun başlığı 7 | Uzun sütun başlığı 8 | Uzun sütun başlığı 9 | Uzun sütun başlığı 10 | Uzun sütun başlığı 11 | Uzun sütun başlığı 12 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| değer_1_xxxxxxxxxxxxxxxxxxxx | değer_2_xxxxxxxxxxxxxxxxxxxx | değer_3_xxxxxxxxxxxxxxxxxxxx | değer_4_xxxxxxxxxxxxxxxxxxxx | değer_5_xxxxxxxxxxxxxxxxxxxx | değer_6_xxxxxxxxxxxxxxxxxxxx | değer_7_xxxxxxxxxxxxxxxxxxxx | değer_8_xxxxxxxxxxxxxxxxxxxx | değer_9_xxxxxxxxxxxxxxxxxxxx | değer_10_xxxxxxxxxxxxxxxxxxxx | değer_11_xxxxxxxxxxxxxxxxxxxx | değer_12_xxxxxxxxxxxxxxxxxxxx |

\`\`\`text
#0  sumList(Node const*) -> sumList(Node const*) -> sumList(Node const*) -> sumList(Node const*) -> sumList(Node const*) -> sumList(Node const*) -> sumList(Node const*) -> sumList(Node const*) -> sumList(Node const*) -> sumList(Node const*) -> sumList(Node const*) -> sumList(Node const*) -> sumList(Node const*) -> sumList(Node const*) -> sumList(Node const*) -> at /home/tester/workspace/debug-playground/build/gcc-debug/_deps/googletest-src/googletest/include/gtest/internal/very_long_directory_name_without_any_break/very_long_directory_name_without_any_break/very_long_directory_name_without_any_break/very_long_directory_name_without_any_break/very_long_directory_name_without_any_break/very_long_directory_name_without_any_break/crasher.cpp
Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. Bu satır bilerek çok uzun tutuldu, kart detayında metnin alt satıra düzgün geçip geçmediğini ve yana kaydırma çubuğu çıkıp çıkmadığını görmek için yazıldı. 
\`\`\`
{noformat}`;

let counter = 0;
const stamp = () => {
  counter += 1;
  return new Date(Date.now() + counter).toISOString().replace("Z", "+0000");
};

const issues = new Map();
const projectNumbers = new Map();
let nextNumber = 1;
const addIssue = (summary, statusId, fields = {}, project = "MOZ") => {
  const number = (projectNumbers.get(project) ?? 0) + 1;
  projectNumbers.set(project, number);
  const key = `${project}-${number}`;
  issues.set(key, {
    id: String(nextNumber++),
    key,
    summary,
    description: "",
    statusId,
    priorityId: "3",
    labels: [],
    ...fields,
    updated: stamp(),
    comments: [],
    worklogs: [],
  });
  return key;
};
addIssue("crasher: sumList listenin sonunda SIGSEGV veriyor", "1", {
  description,
  priorityId: "2",
  labels: ["bug"],
});

let failing = false;

const status = (id) => {
  const found = statuses.find((entry) => entry.id === id);
  return {
    id: found.id,
    name: found.name,
    statusCategory: { key: found.category },
  };
};
const priority = (id) => priorities.find((entry) => entry.id === id) ?? null;
const issueJson = (issue) => ({
  id: issue.id,
  key: issue.key,
  self: `${ORIGIN}/rest/api/2/issue/${issue.key}`,
  fields: {
    summary: issue.summary,
    description: issue.description || null,
    status: status(issue.statusId),
    priority: priority(issue.priorityId),
    labels: issue.labels,
    updated: issue.updated,
  },
});

const send = (response, code, body) => {
  if (body === undefined) {
    response.writeHead(code);
    response.end();
    return;
  }
  response.writeHead(code, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
};
const notFound = (response, what) =>
  send(response, 404, {
    errorMessages: [`${what} does not exist`],
    errors: {},
  });

const readBody = (request) =>
  new Promise((resolve, reject) => {
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => {
      try {
        resolve(text ? JSON.parse(text) : null);
      } catch (error) {
        reject(error);
      }
    });
  });

const routes = [
  [
    "GET",
    /^\/rest\/api\/2\/myself$/,
    (_, response) =>
      send(response, 200, { name: "tester", displayName: "Mock Tester" }),
  ],
  [
    "GET",
    /^\/rest\/agile\/1\.0\/board\/(\d+)$/,
    (_, response, [id]) =>
      Number(id) === BOARD_ID
        ? send(response, 200, {
            id: BOARD_ID,
            name: "Mock board",
            type: "kanban",
          })
        : notFound(response, `Board ${id}`),
  ],
  [
    "GET",
    /^\/rest\/agile\/1\.0\/board\/(\d+)\/configuration$/,
    (_, response, [id]) =>
      Number(id) === BOARD_ID
        ? send(response, 200, {
            id: BOARD_ID,
            columnConfig: {
              columns: columns.map((column) => ({
                name: column.name,
                statuses: column.statuses.map((statusId) => ({ id: statusId })),
              })),
            },
          })
        : notFound(response, `Board ${id}`),
  ],
  [
    "GET",
    /^\/rest\/api\/2\/status$/,
    (_, response) =>
      send(
        response,
        200,
        statuses.map((entry) => status(entry.id)),
      ),
  ],
  [
    "GET",
    /^\/rest\/api\/2\/priority$/,
    (_, response) => send(response, 200, priorities),
  ],
  [
    "GET",
    /^\/rest\/agile\/1\.0\/board\/(\d+)\/issue$/,
    (_, response, [id], url) => {
      if (Number(id) !== BOARD_ID) return notFound(response, `Board ${id}`);
      const startAt = Number(url.searchParams.get("startAt") ?? 0);
      const maxResults = Math.min(
        Number(url.searchParams.get("maxResults") ?? 50),
        50,
      );
      const all = [...issues.values()];
      send(response, 200, {
        startAt,
        maxResults,
        total: all.length,
        issues: all.slice(startAt, startAt + maxResults).map(issueJson),
      });
    },
  ],
  [
    "GET",
    /^\/rest\/api\/2\/search$/,
    (_, response, __, url) => {
      const jql = url.searchParams.get("jql") ?? "";
      const max = Math.min(
        Number(url.searchParams.get("maxResults") ?? 50),
        100,
      );
      let found = [...issues.values()];
      const list = jql.match(/issuekey in \(([^)]*)\)/);
      const one = jql.match(/issuekey = "([^"]+)"/);
      const keys = list
        ? list[1].split(",").map((key) => key.trim().replace(/"/g, ""))
        : one
          ? [one[1]]
          : null;
      if (keys) {
        // JIRA fails the whole query on a key that does not exist.
        const missing = keys.find((key) => !issues.has(key));
        if (missing)
          return send(response, 400, {
            errorMessages: [
              `An issue with key '${missing}' does not exist for field 'issuekey'.`,
            ],
            errors: {},
          });
        found = found.filter((issue) => keys.includes(issue.key));
      }
      if (jql.includes("resolution = Unresolved"))
        found = found.filter((issue) => issue.statusId !== "10002");
      const text = jql.match(/text ~ "((?:[^"\\]|\\.)*)"/);
      if (text) {
        const words = text[1].toLowerCase().split(/\s+/).filter(Boolean);
        found = found.filter((issue) => {
          const haystack =
            `${issue.key} ${issue.summary} ${issue.description}`.toLowerCase();
          return words.every((word) => haystack.includes(word));
        });
      }
      if (jql.includes("ORDER BY updated DESC"))
        found.sort((a, b) => b.updated.localeCompare(a.updated));
      send(response, 200, {
        startAt: 0,
        maxResults: max,
        total: found.length,
        issues: found.slice(0, max).map(issueJson),
      });
    },
  ],
  [
    "GET",
    /^\/rest\/api\/2\/issue\/([A-Z]+-\d+)$/,
    (_, response, [key]) => {
      const issue = issues.get(key);
      issue
        ? send(response, 200, issueJson(issue))
        : notFound(response, `Issue ${key}`);
    },
  ],
  [
    "GET",
    /^\/rest\/api\/2\/issue\/([A-Z]+-\d+)\/transitions$/,
    (_, response, [key]) => {
      const issue = issues.get(key);
      if (!issue) return notFound(response, `Issue ${key}`);
      send(response, 200, {
        transitions: workflow[issue.statusId].map((to) => ({
          id: `${issue.statusId}-${to}`,
          name: status(to).name,
          to: status(to),
        })),
      });
    },
  ],
  [
    "POST",
    /^\/rest\/api\/2\/issue\/([A-Z]+-\d+)\/transitions$/,
    async (request, response, [key]) => {
      const issue = issues.get(key);
      if (!issue) return notFound(response, `Issue ${key}`);
      const body = await readBody(request);
      const [from, to] = String(body?.transition?.id ?? "").split("-");
      if (from !== issue.statusId || !workflow[from]?.includes(to)) {
        return send(response, 400, {
          errorMessages: ["Transition is not valid for this issue"],
          errors: {},
        });
      }
      issue.statusId = to;
      issue.updated = stamp();
      send(response, 204);
    },
  ],
  [
    "POST",
    /^\/rest\/api\/2\/issue\/([A-Z]+-\d+)\/comment$/,
    async (request, response, [key]) => {
      const issue = issues.get(key);
      if (!issue) return notFound(response, `Issue ${key}`);
      const body = await readBody(request);
      if (typeof body?.body !== "string" || !body.body.trim()) {
        return send(response, 400, {
          errorMessages: [],
          errors: { comment: "Comment body can not be empty!" },
        });
      }
      issue.comments.push(body.body);
      console.log(`${key} comment:\n${body.body}`);
      send(response, 201, {
        id: String(issue.comments.length),
        body: body.body,
      });
    },
  ],
  [
    "POST",
    /^\/rest\/api\/2\/issue\/([A-Z]+-\d+)\/worklog$/,
    async (request, response, [key]) => {
      const issue = issues.get(key);
      if (!issue) return notFound(response, `Issue ${key}`);
      const body = await readBody(request);
      const time = String(body?.timeSpent ?? "").trim();
      if (!/^(\d+[wdhm])(\s+\d+[wdhm])*$/.test(time)) {
        return send(response, 400, {
          errorMessages: [],
          errors: { timeLogged: "Invalid time duration entered." },
        });
      }
      issue.worklogs.push({ time, comment: body.comment ?? "" });
      console.log(`${key} worklog ${time}:\n${body.comment ?? ""}`);
      send(response, 201, {
        id: String(issue.worklogs.length),
        timeSpent: time,
      });
    },
  ],
  [
    "PUT",
    /^\/rest\/api\/2\/issue\/([A-Z]+-\d+)$/,
    async (request, response, [key]) => {
      const issue = issues.get(key);
      if (!issue) return notFound(response, `Issue ${key}`);
      const fields = (await readBody(request))?.fields ?? {};
      if (fields.priority && !priority(fields.priority.id)) {
        return send(response, 400, {
          errorMessages: [],
          errors: { priority: "Priority is not valid" },
        });
      }
      if (typeof fields.summary === "string") issue.summary = fields.summary;
      if (typeof fields.description === "string")
        issue.description = fields.description;
      if (fields.priority) issue.priorityId = fields.priority.id;
      if (Array.isArray(fields.labels)) issue.labels = fields.labels;
      issue.updated = stamp();
      send(response, 204);
    },
  ],
];

const server = createServer(async (request, response) => {
  const url = new URL(request.url, ORIGIN);
  const auth = request.headers.authorization ?? "";
  console.log(`${request.method} ${url.pathname}${url.search}`);
  if (DELAY > 0) await new Promise((resolve) => setTimeout(resolve, DELAY));
  if (!auth.startsWith("Bearer ") || auth === "Bearer bad")
    return send(response, 401);
  if (failing)
    return send(response, 503, {
      errorMessages: ["Mock JIRA is failing on purpose"],
      errors: {},
    });
  for (const [method, pattern, handler] of routes) {
    const match = url.pathname.match(pattern);
    if (match && request.method === method) {
      try {
        return await handler(request, response, match.slice(1), url);
      } catch (error) {
        return send(response, 400, {
          errorMessages: [String(error)],
          errors: {},
        });
      }
    }
  }
  notFound(response, url.pathname);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(
    `Mock JIRA on ${ORIGIN} — ${issues.size} issues, any token but "bad".`,
  );
  console.log(
    "Commands: touch KEY | move KEY STATUS_ID | add SUMMARY | remove KEY | fail on|off | list",
  );
});

createInterface({ input: process.stdin }).on("line", (line) => {
  const [command, first, ...rest] = line.trim().split(/\s+/);
  const issue = first ? issues.get(first) : undefined;
  switch (command) {
    case "touch":
      if (!issue) return console.log("No such issue");
      issue.summary = `${issue.summary} (changed elsewhere)`;
      issue.updated = stamp();
      return console.log(
        `${first} changed; an edit from Mozaik now hits the conflict check`,
      );
    case "move":
      if (!issue || !statuses.some((entry) => entry.id === rest[0])) {
        return console.log(
          "Usage: move KEY STATUS_ID (1, 10000, 3, 10001, 10002)",
        );
      }
      issue.statusId = rest[0];
      issue.updated = stamp();
      return console.log(`${first} is now ${status(rest[0]).name}`);
    case "add":
      return console.log(
        `Added ${addIssue([first, ...rest].filter(Boolean).join(" ") || "New issue", "1")}`,
      );
    case "remove":
      return console.log(
        issues.delete(first) ? `Removed ${first}` : "No such issue",
      );
    case "fail":
      failing = first === "on";
      return console.log(
        failing ? "Every request now fails with 503" : "Requests succeed again",
      );
    case "list":
      for (const entry of issues.values()) {
        console.log(
          `${entry.key}  [${status(entry.statusId).name}]  ${entry.summary}  ${entry.labels.join(",")}`,
        );
      }
      return;
    default:
      if (command)
        console.log(
          "Commands: touch KEY | move KEY STATUS_ID | add SUMMARY | remove KEY | fail on|off | list",
        );
  }
});

const fs = require("fs");
const path = require("path");
const Converter = require("openapi-to-postmanv2");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const BACKEND_ROOT = path.resolve(__dirname, "..");
const OPENAPI_PATH = path.join(BACKEND_ROOT, "docs/openapi.yaml");
const POSTMAN_DIR = path.join(BACKEND_ROOT, "docs/postman");
const COLLECTION_OUT = path.join(
  POSTMAN_DIR,
  "Cafe_Pool_POS_API.postman_collection.json",
);
const ENV_OUT = path.join(
  POSTMAN_DIR,
  "Cafe_POS_Local.postman_environment.json",
);

const PORT = Number(process.env.PORT) || 5000;
const BASE_URL = `http://localhost:${PORT}`;

function convertOpenApi(filePath) {
  return new Promise((resolve, reject) => {
    Converter.convert(
      { type: "file", data: filePath },
      {
        folderStrategy: "Tags",
        requestParametersResolution: "Example",
        exampleParametersResolution: "Example",
        includeAuthInfoInExample: false,
        indentCharacter: "  ",
      },
      (err, result) => {
        if (err) return reject(err);
        if (!result.result || !result.output?.[0]?.data) {
          return reject(
            new Error(result.reason || "OpenAPI to Postman conversion failed"),
          );
        }
        return resolve(result.output[0].data);
      },
    );
  });
}

function makeTestEvent(lines) {
  return [
    {
      listen: "test",
      script: {
        type: "text/javascript",
        exec: lines,
      },
    },
  ];
}

function getNormalizedPath(item) {
  const pathParts = item.request?.url?.path || [];
  return `/${pathParts.join("/")}`;
}

function applyPathVariables(item) {
  const url = item.request?.url;
  if (!url) return;

  if (Array.isArray(url.host)) {
    url.host = url.host.map((h) => (h === "{{baseUrl}}" ? "{{base_url}}" : h));
  }
  if (!url.raw && Array.isArray(url.host) && Array.isArray(url.path)) {
    url.raw = `${url.host.join("")}/${url.path.join("/")}`;
  } else if (typeof url.raw === "string") {
    url.raw = url.raw.replace(/\{\{baseUrl\}\}/g, "{{base_url}}");
  }

  for (const resExample of item.response || []) {
    if (Array.isArray(resExample.originalRequest?.url?.host)) {
      resExample.originalRequest.url.host =
        resExample.originalRequest.url.host.map((h) =>
          h === "{{baseUrl}}" ? "{{base_url}}" : h,
        );
    }
  }

  const fullPath = getNormalizedPath(item);
  const pathVars = url.variable || [];
  const replaceVar = (key, value) => {
    const found = pathVars.find((v) => v.key === key);
    if (found) found.value = value;
  };

  if (fullPath.includes("/api/admin/addons/")) {
    replaceVar("addonId", "{{addon_id}}");
  } else if (fullPath.includes("/api/admin/addon-categories/")) {
    replaceVar("id", "{{addon_category_id}}");
  } else if (fullPath.includes("/api/admin/zones/")) {
    replaceVar("id", "{{zone_id}}");
  } else if (fullPath.includes("/api/auth/staff/")) {
    replaceVar("id", "{{staff_id}}");
  } else if (fullPath.includes("/api/admin/menu/variants/")) {
    replaceVar("variantId", "{{variant_id}}");
  } else if (fullPath.includes("/api/admin/menu/")) {
    replaceVar("id", "{{menu_item_id}}");
    replaceVar("menuItemId", "{{menu_item_id}}");
  } else if (fullPath.includes("/api/inventory/")) {
    replaceVar("id", "{{inventory_item_id}}");
  } else if (fullPath.includes("/api/admin/tables/")) {
    replaceVar("id", "{{table_id}}");
  } else if (fullPath.includes("/api/super-admin/cafes/")) {
    replaceVar("id", "{{new_cafe_id}}");
  } else if (fullPath.includes("/api/public/customers/")) {
    replaceVar("customerId", "{{customer_id}}");
  } else if (fullPath.includes("/api/customers/")) {
    replaceVar("phone", "9555555555");
  } else if (fullPath.includes("/api/wallet-transactions/")) {
    replaceVar("id", "{{wallet_tx_id}}");
  } else if (
    fullPath.includes("/api/public/pool/") ||
    fullPath.includes("/api/pool/")
  ) {
    replaceVar("poolLogId", "{{pool_log_id}}");
  } else if (fullPath.includes("/api/public/t/")) {
    replaceVar("qrToken", "{{qr_token}}");
  } else if (fullPath.includes("/api/sessions/")) {
    replaceVar("sessionId", "{{session_id}}");
  } else if (fullPath.includes("/api/orders/")) {
    replaceVar("id", "{{order_id}}");
  } else if (fullPath.includes("/api/order-items/")) {
    replaceVar("itemId", "{{order_item_id}}");
  } else if (fullPath.includes("/api/kds/items/")) {
    replaceVar("id", "{{order_item_id}}");
  }
}

function resolveBearerToken(method, routePath, bodyRaw = "") {
  if (routePath.startsWith("/api/sync/")) return null;
  if (
    routePath === "/api/health" ||
    routePath === "/api/ready" ||
    routePath === "/api/docs/" ||
    routePath === "/api/auth/login" ||
    routePath === "/api/auth/refresh" ||
    routePath === "/api/auth/logout" ||
    routePath.startsWith("/api/public/") ||
    (routePath.startsWith("/api/sessions/") && method === "GET")
  ) {
    return null;
  }
  if (routePath.startsWith("/api/super-admin/")) {
    return "{{super_admin_token}}";
  }
  if (routePath.startsWith("/api/kds/")) {
    return bodyRaw.includes("SERVED")
      ? "{{waiter_token}}"
      : "{{kitchen_token}}";
  }
  if (
    routePath.startsWith("/api/waiter/") ||
    routePath.startsWith("/api/order-items/") ||
    routePath.startsWith("/api/tables/") ||
    routePath.startsWith("/api/wallet-transactions/") ||
    routePath === "/api/customers/wallet/recharge" ||
    routePath === "/api/customers/search" ||
    routePath === "/api/wallets/dashboard" ||
    routePath === "/api/wallets/recharges" ||
    /^\/api\/customers\/[^/]+\/wallet$/.test(routePath) ||
    routePath === "/api/orders/takeaway" ||
    /\/api\/sessions\/.+\/(close|checkout|receipt)$/.test(routePath) ||
    /\/api\/orders\/.+\/(accept|reject|cancel|items)/.test(routePath)
  ) {
    return "{{waiter_token}}";
  }
  if (routePath === "/api/orders" && method === "POST") {
    return bodyRaw.includes("autoAccept") ? "{{waiter_token}}" : null;
  }
  return "{{owner_token}}";
}

function buildTestScript(method, routePath, itemName) {
  if (routePath === "/api/health") {
    return [
      "pm.test('Status is 200 OK', function () {",
      "  pm.response.to.have.status(200);",
      "});",
      "pm.test('Database is connected', function () {",
      "  const json = pm.response.json();",
      "  pm.expect(json.status).to.eql('ok');",
      "  pm.expect(json.database).to.eql('connected');",
      "});",
    ];
  }

  if (routePath === "/api/ready") {
    return [
      "pm.test('Readiness check is 200 OK', function () {",
      "  pm.response.to.have.status(200);",
      "});",
      "pm.test('Database is ready', function () {",
      "  const json = pm.response.json();",
      "  pm.expect(json.status).to.eql('ready');",
      "});",
    ];
  }

  if (routePath === "/api/docs/") {
    return [
      "pm.test('Swagger UI loads (200)', function () {",
      "  pm.response.to.have.status(200);",
      "});",
    ];
  }

  if (routePath === "/api/auth/login") {
    if (itemName.includes("Super Admin")) {
      return [
        "pm.test('Super Admin login succeeds (200)', function () {",
        "  pm.response.to.have.status(200);",
        "});",
        "const json = pm.response.json();",
        "if (json.accessToken || json.token) pm.environment.set('super_admin_token', json.accessToken || json.token);",
      ];
    }
    if (itemName.includes("Waiter")) {
      return [
        "pm.test('Waiter login succeeds (200)', function () {",
        "  pm.response.to.have.status(200);",
        "});",
        "const json = pm.response.json();",
        "if (json.accessToken || json.token) pm.environment.set('waiter_token', json.accessToken || json.token);",
      ];
    }
    if (itemName.includes("Kitchen")) {
      return [
        "pm.test('Kitchen login succeeds (200)', function () {",
        "  pm.response.to.have.status(200);",
        "});",
        "const json = pm.response.json();",
        "if (json.accessToken || json.token) pm.environment.set('kitchen_token', json.accessToken || json.token);",
      ];
    }
    return [
      "pm.test('Owner login succeeds (200)', function () {",
      "  pm.response.to.have.status(200);",
      "});",
      "const json = pm.response.json();",
      "if (json.accessToken || json.token) pm.environment.set('owner_token', json.accessToken || json.token);",
      "if (json.refreshToken) pm.environment.set('refresh_token', json.refreshToken);",
      "if (json.user && json.user.cafeId) pm.environment.set('cafe_id', json.user.cafeId);",
    ];
  }

  if (routePath === "/api/auth/refresh") {
    return [
      "pm.test('Refresh rotation succeeds (200)', function () {",
      "  pm.response.to.have.status(200);",
      "});",
      "const json = pm.response.json();",
      "if (json.accessToken || json.token) pm.environment.set('owner_token', json.accessToken || json.token);",
      "if (json.refreshToken) pm.environment.set('refresh_token', json.refreshToken);",
    ];
  }

  if (
    routePath === "/api/admin/cafe" &&
    (method === "GET" || method === "PUT")
  ) {
    return [
      `pm.test('${method} cafe settings succeeds (200)', function () {`,
      "  pm.response.to.have.status(200);",
      "});",
      "const cafe = pm.response.json();",
      "if (cafe.staffCancelPin) pm.environment.set('staff_cancel_pin', cafe.staffCancelPin);",
    ];
  }

  if (routePath === "/api/admin/upload" && method === "POST") {
    return [
      "pm.test('Upload succeeds (201) or prompts for file (400 in headless runner)', function () {",
      "  pm.expect([201, 400]).to.include(pm.response.code);",
      "});",
    ];
  }

  if (routePath === "/api/admin/addons" && method === "GET") {
    return [
      "pm.test('List cafe addons succeeds (200)', function () {",
      "  pm.response.to.have.status(200);",
      "});",
      "const addons = pm.response.json();",
      "if (Array.isArray(addons) && addons.length > 0) pm.environment.set('addon_id', addons[0].id);",
    ];
  }

  if (routePath === "/api/admin/addons" && method === "POST") {
    return [
      "pm.test('Create cafe addon returns 201', function () {",
      "  pm.response.to.have.status(201);",
      "});",
      "const addon = pm.response.json();",
      "if (addon.id) pm.environment.set('addon_id', addon.id);",
    ];
  }

  if (routePath === "/api/admin/menu" && method === "GET") {
    return [
      "pm.test('List menu succeeds (200)', function () {",
      "  pm.response.to.have.status(200);",
      "});",
      "const items = pm.response.json();",
      "if (Array.isArray(items) && items.length > 0) {",
      "  pm.environment.set('menu_item_id', items[0].id);",
      "  if (items[0].variants && items[0].variants.length > 0) pm.environment.set('variant_id', items[0].variants[0].id);",
      "  if (items[0].addons && items[0].addons.length > 0) pm.environment.set('addon_id', items[0].addons[0].id);",
      "}",
    ];
  }

  if (routePath === "/api/admin/menu" && method === "POST") {
    return [
      "pm.test('Create menu item returns 201', function () {",
      "  pm.response.to.have.status(201);",
      "});",
      "const item = pm.response.json();",
      "if (item.id) pm.environment.set('menu_item_id', item.id);",
      "if (item.variants && item.variants.length > 0) pm.environment.set('variant_id', item.variants[0].id);",
      "if (item.addons && item.addons.length > 0) pm.environment.set('addon_id', item.addons[0].id);",
    ];
  }

  if (routePath === "/api/admin/tables" && method === "GET") {
    return [
      "pm.test('List tables succeeds (200)', function () {",
      "  pm.response.to.have.status(200);",
      "});",
      "const tables = pm.response.json();",
      "if (Array.isArray(tables) && tables.length > 0) {",
      "  pm.environment.set('table_id', tables[0].id);",
      "  pm.environment.set('qr_token', tables[0].qrToken);",
      "}",
    ];
  }

  if (routePath === "/api/admin/tables" && method === "POST") {
    return [
      "pm.test('Create table returns 201', function () {",
      "  pm.response.to.have.status(201);",
      "});",
      "const table = pm.response.json();",
      "if (table.id) pm.environment.set('table_id', table.id);",
      "if (table.qrToken) pm.environment.set('qr_token', table.qrToken);",
    ];
  }

  if (routePath.endsWith("/regenerate-qr") && method === "POST") {
    return [
      "pm.test('Regenerate QR succeeds (200)', function () {",
      "  pm.response.to.have.status(200);",
      "});",
      "const table = pm.response.json();",
      "if (table.qrToken) pm.environment.set('qr_token', table.qrToken);",
    ];
  }

  if (routePath === "/api/super-admin/cafes" && method === "POST") {
    return [
      "pm.test('Onboard cafe returns 201', function () {",
      "  pm.response.to.have.status(201);",
      "});",
      "const json = pm.response.json();",
      "if (json.cafe && json.cafe.id) pm.environment.set('new_cafe_id', json.cafe.id);",
    ];
  }

  if (
    routePath.startsWith("/api/public/t/") &&
    routePath.endsWith("/session") &&
    method === "POST"
  ) {
    return [
      "pm.test('Session join/create succeeds (200 or 201)', function () {",
      "  pm.expect([200, 201]).to.include(pm.response.code);",
      "});",
      "const data = pm.response.json();",
      "const sessionId = (data.session && data.session.id) || data.sessionId || data.id;",
      "const customerId = (data.customer && data.customer.id) || data.customerId || (data.session && data.session.primaryCustomerId);",
      "if (sessionId) pm.environment.set('session_id', sessionId);",
      "if (customerId) pm.environment.set('customer_id', customerId);",
    ];
  }

  if (routePath.startsWith("/api/public/t/") && method === "GET") {
    return [
      "pm.test('Public QR lookup succeeds (200)', function () {",
      "  pm.response.to.have.status(200);",
      "});",
      "const data = pm.response.json();",
      "const menu = data.menu || [];",
      "if (Array.isArray(menu) && menu.length > 0) {",
      "  const chosen = menu.find((m) => m.requiresKitchen !== false) || menu[0];",
      "  pm.environment.set('menu_item_id', chosen.id);",
      "  if (chosen.variants && chosen.variants.length > 0) pm.environment.set('variant_id', chosen.variants[0].id);",
      "  if (chosen.addons && chosen.addons.length > 0) pm.environment.set('addon_id', chosen.addons[0].id);",
      "}",
      "if (data.activeSession && data.activeSession.id) pm.environment.set('session_id', data.activeSession.id);",
    ];
  }

  if (routePath === "/api/orders" && method === "POST") {
    if (itemName.includes("Walk-In")) {
      return [
        "pm.test('Staff walk-in order created (201)', function () {",
        "  pm.response.to.have.status(201);",
        "});",
        "const order = pm.response.json();",
        "if (order.id && !pm.environment.get('order_id')) pm.environment.set('order_id', order.id);",
        "if (order.items && order.items.length > 0 && !pm.environment.get('order_item_id')) pm.environment.set('order_item_id', order.items[0].id);",
      ];
    }
    return [
      "pm.test('Customer order created (201)', function () {",
      "  pm.response.to.have.status(201);",
      "});",
      "const order = pm.response.json();",
      "if (order.id) pm.environment.set('order_id', order.id);",
      "if (order.items && order.items.length > 0) pm.environment.set('order_item_id', order.items[0].id);",
    ];
  }

  if (routePath.endsWith("/accept") && method === "PATCH") {
    return [
      "pm.test('Accept order succeeds (200)', function () {",
      "  pm.response.to.have.status(200);",
      "});",
      "const order = pm.response.json();",
      "if (order.items && order.items.length > 0) pm.environment.set('order_item_id', order.items[0].id);",
    ];
  }

  if (routePath.endsWith("/reject") && method === "PATCH") {
    return [
      "pm.test('Reject order returns 200 or 400 if already accepted', function () {",
      "  pm.expect([200, 400]).to.include(pm.response.code);",
      "});",
    ];
  }

  if (routePath === "/api/kds/items" && method === "GET") {
    return [
      "pm.test('Get KDS items succeeds (200)', function () {",
      "  pm.response.to.have.status(200);",
      "});",
      "const data = pm.response.json();",
      "const list = data.items || data.vegItems || data.nonVegItems || Object.values(data.byCategory || {}).flat();",
      "if (Array.isArray(list) && list.length > 0 && list[0].id) pm.environment.set('order_item_id', list[0].id);",
    ];
  }

  if (routePath === "/api/auth/staff" && method === "POST") {
    return [
      "pm.test('Create staff returns 201', function () {",
      "  pm.response.to.have.status(201);",
      "});",
      "const staff = pm.response.json();",
      "if (staff.id) pm.environment.set('staff_id', staff.id);",
    ];
  }

  if (routePath === "/api/admin/zones" && method === "POST") {
    return [
      "pm.test('Create zone returns 201', function () {",
      "  pm.response.to.have.status(201);",
      "});",
      "const zone = pm.response.json();",
      "if (zone.id) pm.environment.set('zone_id', zone.id);",
    ];
  }

  if (routePath === "/api/admin/addon-categories" && method === "POST") {
    return [
      "pm.test('Create addon category returns 201', function () {",
      "  pm.response.to.have.status(201);",
      "});",
      "const cat = pm.response.json();",
      "if (cat.id) pm.environment.set('addon_category_id', cat.id);",
    ];
  }

  if (routePath.endsWith("/wallet/topup") && method === "POST") {
    return [
      "pm.test('QR Wallet top-up request returns 201 PENDING', function () {",
      "  pm.response.to.have.status(201);",
      "});",
      "const json = pm.response.json();",
      "if (json.transaction && json.transaction.id) pm.environment.set('wallet_tx_id', json.transaction.id);",
    ];
  }

  if (
    routePath.startsWith("/api/wallet-transactions/") &&
    routePath.endsWith("/reject")
  ) {
    return [
      "pm.test('Reject wallet tx returns 200 or 400 if already approved', function () {",
      "  pm.expect([200, 400]).to.include(pm.response.code);",
      "});",
    ];
  }

  if (/\/api\/sessions\/.+\/close$/.test(routePath) && method === "POST") {
    return [
      "pm.test('Close session returns 200 or 400 UNSERVED_ITEMS_EXIST', function () {",
      "  pm.expect([200, 400]).to.include(pm.response.code);",
      "});",
    ];
  }

  if (routePath.endsWith("/pool/start") && method === "POST") {
    return [
      "pm.test('Start pool timer returns 201', function () {",
      "  pm.response.to.have.status(201);",
      "});",
      "const json = pm.response.json();",
      "if (json.poolLog && json.poolLog.id) pm.environment.set('pool_log_id', json.poolLog.id);",
    ];
  }

  if (routePath === "/api/sync/push" || routePath === "/api/sync/pull") {
    return [
      "pm.test('Sync endpoint returns 200', function () {",
      "  pm.response.to.have.status(200);",
      "});",
    ];
  }

  const postReturns200 =
    method === "POST" &&
    (routePath.endsWith("/logout") ||
      routePath.endsWith("/logout-all") ||
      routePath.endsWith("/regenerate-qr") ||
      routePath.endsWith("/stop") ||
      routePath.startsWith("/api/tables/"));
  const expectedCode = method === "POST" && !postReturns200 ? 201 : 200;
  return [
    `pm.test('Status is ${expectedCode}', function () {`,
    `  pm.response.to.have.status(${expectedCode});`,
    "});",
  ];
}

function patchRequestItem(item) {
  applyPathVariables(item);

  const req = item.request;
  const method = req.method;
  const routePath = getNormalizedPath(item);

  if (Array.isArray(req.header)) {
    for (const h of req.header) {
      if (h.key.toLowerCase() === "x-cafe-id") {
        h.disabled = true;
      }
    }
  }

  if (Array.isArray(req.url?.query)) {
    for (const q of req.url.query) {
      if (routePath === "/api/super-admin/audit-logs") {
        q.disabled = true;
      }
    }
  }

  if (req.body?.mode === "raw" && typeof req.body.raw === "string") {
    if (routePath === "/api/sync/push" && method === "POST") {
      req.body.raw = JSON.stringify({ events: [] }, null, 2);
    } else if (routePath === "/api/auth/staff" && method === "POST") {
      req.body.raw = JSON.stringify(
        {
          name: "Floor Waiter",
          phone: "81{{$timestamp}}",
          password: "secret123",
          role: "WAITER",
        },
        null,
        2,
      );
    } else if (routePath === "/api/admin/zones" && method === "POST") {
      req.body.raw = JSON.stringify(
        {
          name: "Patio {{$timestamp}}",
          description: "Outdoor seating",
          sortOrder: 4,
        },
        null,
        2,
      );
    } else if (
      routePath === "/api/admin/addon-categories" &&
      method === "POST"
    ) {
      req.body.raw = JSON.stringify(
        { name: "Syrups {{$timestamp}}", sortOrder: 6 },
        null,
        2,
      );
    } else if (
      routePath === "/api/super-admin/addon-categories" &&
      method === "POST"
    ) {
      req.body.raw = JSON.stringify(
        { name: "Platform Spices {{$timestamp}}", sortOrder: 7 },
        null,
        2,
      );
    } else if (routePath === "/api/admin/addons" && method === "POST") {
      req.body.raw = JSON.stringify(
        { name: "Syrup {{$timestamp}}", category: "Dairy & Milk", price: 45 },
        null,
        2,
      );
    } else if (routePath === "/api/admin/menu" && method === "POST") {
      req.body.raw = JSON.stringify(
        {
          name: "Peri Peri Fries {{$timestamp}}",
          description: "Crispy fries tossed in peri peri seasoning",
          category: "Snacks",
          imageUrl: "https://placehold.co/400x300?text=Fries",
          basePrice: 140,
          dietType: "VEG",
          requiresKitchen: true,
          taxPercentage: 5,
          variants: [
            { name: "Regular", price: 140, isDefault: true },
            { name: "Large", price: 190, isDefault: false },
          ],
          addonIds: ["{{addon_id}}"],
        },
        null,
        2,
      );
    } else if (routePath === "/api/admin/tables" && method === "POST") {
      req.body.raw = JSON.stringify(
        { tableCode: "Pool-{{$timestamp}}", type: "POOL", hourlyRate: 240 },
        null,
        2,
      );
    } else if (routePath.startsWith("/api/admin/menu/") && method === "PUT") {
      req.body.raw = JSON.stringify(
        {
          description: "Crispy fries with signature peri peri spice",
          basePrice: 145,
          taxPercentage: 5,
          variants: [
            {
              id: "{{variant_id}}",
              name: "Regular",
              price: 145,
              isDefault: true,
            },
          ],
          addonIds: ["{{addon_id}}"],
        },
        null,
        2,
      );
    } else if (routePath === "/api/super-admin/cafes" && method === "POST") {
      req.body.raw = JSON.stringify(
        {
          name: "Break & Brew {{$timestamp}}",
          upiId: "breakbrew@upi",
          ownerName: "Vikram",
          ownerPhone: "91{{$timestamp}}",
          ownerPassword: "password123",
        },
        null,
        2,
      );
    } else if (routePath === "/api/orders" && method === "POST") {
      req.body.raw = JSON.stringify(
        {
          sessionId: "{{session_id}}",
          customerId: "{{customer_id}}",
          items: [
            {
              menuItemId: "{{menu_item_id}}",
              menuVariantId: "{{variant_id}}",
              quantity: 2,
              notes: "Less ice",
              addonIds: ["{{addon_id}}"],
            },
            {
              menuItemId: "{{menu_item_id}}",
              menuVariantId: "{{variant_id}}",
              quantity: 1,
              notes: "Extra spicy",
            },
          ],
        },
        null,
        2,
      );
    }
  }

  const token = resolveBearerToken(method, routePath, req.body?.raw || "");
  if (token) {
    req.auth = {
      type: "bearer",
      bearer: [{ key: "token", value: token, type: "string" }],
    };
  } else {
    delete req.auth;
  }
  if (routePath.startsWith("/api/sync/")) {
    delete req.auth;
    req.header = req.header || [];
    const hubKeyHeader = req.header.find(
      (header) => header.key.toLowerCase() === "x-hub-api-key",
    );
    if (hubKeyHeader) {
      hubKeyHeader.value = "{{hub_api_key}}";
      hubKeyHeader.disabled = false;
    } else {
      req.header.push({
        key: "X-Hub-Api-Key",
        value: "{{hub_api_key}}",
        type: "text",
      });
    }
  }

  item.event = makeTestEvent(buildTestScript(method, routePath, item.name));
}

function expandMultiFlowRequests(collection) {
  const healthFolder = collection.item.find((f) => f.name.startsWith("01."));
  if (healthFolder) {
    const hasDocs = healthFolder.item.some(
      (i) => getNormalizedPath(i) === "/api/docs/",
    );
    if (!hasDocs) {
      healthFolder.item.push({
        name: "Interactive Swagger Docs",
        event: makeTestEvent(
          buildTestScript("GET", "/api/docs/", "Interactive Swagger Docs"),
        ),
        request: {
          method: "GET",
          header: [],
          url: {
            raw: "{{base_url}}/api/docs/",
            host: ["{{base_url}}"],
            path: ["api", "docs", ""],
          },
        },
        response: [],
      });
    }
  }

  const authFolder = collection.item.find((f) => f.name.startsWith("02."));
  if (authFolder) {
    const loginIdx = authFolder.item.findIndex(
      (i) => getNormalizedPath(i) === "/api/auth/login",
    );
    if (loginIdx !== -1) {
      const baseLogin = authFolder.item[loginIdx];
      const makeRoleLogin = (label, phone) => {
        const clone = JSON.parse(JSON.stringify(baseLogin));
        clone.name = label;
        clone.request.body.raw = JSON.stringify(
          { phone, password: "admin123" },
          null,
          2,
        );
        clone.event = makeTestEvent(
          buildTestScript("POST", "/api/auth/login", label),
        );
        return clone;
      };
      authFolder.item.splice(
        loginIdx,
        1,
        makeRoleLogin("Login - Waiter (8888888888)", "8888888888"),
        makeRoleLogin("Login - Kitchen (7777777777)", "7777777777"),
        makeRoleLogin("Login - Super Admin (9000000000)", "9000000000"),
        makeRoleLogin("Login - Owner (9999999999)", "9999999999"),
      );
    }
  }

  const ordersFolder = collection.item.find((f) => f.name.startsWith("05."));
  if (ordersFolder) {
    const orderIdx = ordersFolder.item.findIndex(
      (i) => getNormalizedPath(i) === "/api/orders",
    );
    if (orderIdx !== -1) {
      const baseOrder = ordersFolder.item[orderIdx];
      const customerOrder = JSON.parse(JSON.stringify(baseOrder));
      customerOrder.name = "Place Order - Customer QR Batch";
      customerOrder.event = makeTestEvent(
        buildTestScript("POST", "/api/orders", customerOrder.name),
      );

      const walkinOrder = JSON.parse(JSON.stringify(baseOrder));
      walkinOrder.name = "Place Order - Staff Walk-In (autoAccept: true)";
      walkinOrder.request.auth = {
        type: "bearer",
        bearer: [{ key: "token", value: "{{waiter_token}}", type: "string" }],
      };
      walkinOrder.request.body.raw = JSON.stringify(
        {
          sessionId: "{{session_id}}",
          customerId: "{{customer_id}}",
          autoAccept: true,
          items: [
            {
              menuItemId: "{{menu_item_id}}",
              menuVariantId: "{{variant_id}}",
              quantity: 1,
              notes: "Serve immediately",
            },
          ],
        },
        null,
        2,
      );
      walkinOrder.event = makeTestEvent(
        buildTestScript("POST", "/api/orders", walkinOrder.name),
      );

      ordersFolder.item.splice(orderIdx, 1, customerOrder, walkinOrder);
    }
  }

  const kdsFolder = collection.item.find((f) => f.name.startsWith("07."));
  if (kdsFolder) {
    const statusIdx = kdsFolder.item.findIndex(
      (i) =>
        getNormalizedPath(i).startsWith("/api/kds/items/") &&
        i.request.method === "PATCH",
    );
    if (statusIdx !== -1) {
      const basePatch = kdsFolder.item[statusIdx];
      const makeStatusStep = (status, token) => {
        const clone = JSON.parse(JSON.stringify(basePatch));
        clone.name = `Update KDS Item Status -> ${status}`;
        clone.request.auth = {
          type: "bearer",
          bearer: [{ key: "token", value: token, type: "string" }],
        };
        clone.request.body.raw = JSON.stringify({ status }, null, 2);
        clone.event = makeTestEvent(
          buildTestScript("PATCH", "/api/kds/items/:id/status", clone.name),
        );
        return clone;
      };
      kdsFolder.item.splice(
        statusIdx,
        1,
        makeStatusStep("PREPARING", "{{kitchen_token}}"),
        makeStatusStep("READY", "{{kitchen_token}}"),
        makeStatusStep("SERVED", "{{waiter_token}}"),
      );
    }
  }
}

function buildEnvironmentJson() {
  const vars = [
    { key: "base_url", value: BASE_URL, type: "default", enabled: true },
    {
      key: "cafe_id",
      value: "cafe-001-default",
      type: "default",
      enabled: true,
    },
    { key: "new_cafe_id", value: "", type: "default", enabled: true },
    { key: "super_admin_token", value: "", type: "secret", enabled: true },
    { key: "owner_token", value: "", type: "secret", enabled: true },
    { key: "waiter_token", value: "", type: "secret", enabled: true },
    { key: "kitchen_token", value: "", type: "secret", enabled: true },
    { key: "refresh_token", value: "", type: "secret", enabled: true },
    { key: "staff_cancel_pin", value: "1234", type: "secret", enabled: true },
    { key: "hub_api_key", value: "", type: "secret", enabled: true },
    { key: "staff_id", value: "", type: "default", enabled: true },
    { key: "zone_id", value: "", type: "default", enabled: true },
    { key: "addon_category_id", value: "", type: "default", enabled: true },
    { key: "table_id", value: "", type: "default", enabled: true },
    { key: "qr_token", value: "", type: "default", enabled: true },
    { key: "menu_item_id", value: "", type: "default", enabled: true },
    { key: "variant_id", value: "", type: "default", enabled: true },
    { key: "addon_id", value: "", type: "default", enabled: true },
    { key: "customer_id", value: "", type: "default", enabled: true },
    { key: "session_id", value: "", type: "default", enabled: true },
    { key: "order_id", value: "", type: "default", enabled: true },
    { key: "order_item_id", value: "", type: "default", enabled: true },
    { key: "wallet_tx_id", value: "", type: "default", enabled: true },
    { key: "pool_log_id", value: "", type: "default", enabled: true },
  ];

  return {
    id: "cafe-pos-local-env-v2",
    name: "Cafe POS - Local Dev",
    values: vars,
    _postman_variable_scope: "environment",
  };
}

function walkItems(items, fn) {
  for (const entry of items) {
    if (Array.isArray(entry.item)) {
      walkItems(entry.item, fn);
    } else if (entry.request) {
      fn(entry);
    }
  }
}

async function main() {
  const collection = await convertOpenApi(OPENAPI_PATH);
  collection.info.schema =
    "https://schema.getpostman.com/json/collection/v2.1.0/collection.json";
  collection.info.name = "Cafe & Pool Table POS API (Production)";
  collection.variable = [{ key: "base_url", value: BASE_URL, type: "string" }];

  walkItems(collection.item, patchRequestItem);
  expandMultiFlowRequests(collection);
  collection.item.sort((a, b) => a.name.localeCompare(b.name));

  fs.mkdirSync(POSTMAN_DIR, { recursive: true });
  fs.writeFileSync(COLLECTION_OUT, `${JSON.stringify(collection, null, 2)}\n`);
  fs.writeFileSync(
    ENV_OUT,
    `${JSON.stringify(buildEnvironmentJson(), null, 2)}\n`,
  );

  console.log(
    `Synced Postman collection -> ${path.relative(BACKEND_ROOT, COLLECTION_OUT)}`,
  );
  console.log(
    `Synced Postman environment (${BASE_URL}) -> ${path.relative(BACKEND_ROOT, ENV_OUT)}`,
  );
}

main().catch((err) => {
  console.error("Failed to sync Postman files:", err);
  process.exit(1);
});

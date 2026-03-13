# OpenClaw 一鍵部署頁面

## Context

建立一個獨立的 Astro 靜態網站，讓使用者可以一鍵部署 OpenClaw 到 Zeabur 平台。透過串接 Zeabur GraphQL API，實現完整的登入 → 伺服器準備 → 部署流程。

## 架構

- **框架**: Astro (靜態為主 + client-side JS islands)
- **樣式**: Tailwind CSS
- **API**: 直接呼叫 Zeabur GraphQL API (`https://api.zeabur.com/graphql`)
- **認證**: 彈出 zeabur.com/login 視窗，利用 `SameSite=None` 跨域 cookie
- **專案位置**: `/Users/can/Documents/zeabur/openclaw-deploy/`
- **計畫文件**: 將複製到專案根目錄 `docs/plan.md`

## 認證方案：彈出視窗 + 跨域 Cookie

Zeabur 的 token cookie 設定為 `SameSite=None; Secure`（見 `zeabur.com/pages/api/github/callback.tsx:54-56`），允許跨域請求自動帶上 cookie。

**流程：**
1. 點擊「Deploy」按鈕 → 彈出 `zeabur.com/login` 視窗
2. 使用者在 zeabur.com 完成登入（GitHub/Google/Magic Link 都可）
3. 登入後 cookie 設在 `.zeabur.com`
4. 主頁面偵測登入完成（polling `api.zeabur.com/graphql` 的 `me` query，帶 `credentials: 'include'`）
5. 關閉彈出視窗，進入部署流程
6. 後續所有 API 呼叫使用 `credentials: 'include'`，cookie 自動帶上

**優點：** 不需修改任何現有程式碼，支援所有登入方式。

## 使用者流程

```
Landing Page (Logo + 說明 + Deploy 按鈕)
  ↓ 點擊 Deploy
彈出 zeabur.com/login 視窗
  ↓ 使用者登入（任何方式）
偵測到登入完成 → 關閉彈出視窗
  ↓
查詢使用者伺服器 (servers query)
  ↓
┌─ 有伺服器 → 下拉選擇
└─ 沒有伺服器 → 自動購買騰訊雲日本 2c4g 伺服器 (rentServer mutation)
  ↓ 等待伺服器就緒 (polling provisioningStatus)
自動產生 AI Hub Key (createAIHubKey mutation)
  ↓
顯示變數表單 (Domain 可選)
  ↓ 確認部署
呼叫 deployTemplate mutation
  ↓
顯示部署進度 → 完成後導向專案頁面
```

## GraphQL Queries/Mutations

所有請求帶 `credentials: 'include'`，利用 `.zeabur.com` 的 cookie 認證。

### 檢查登入狀態
```graphql
# 參考: dashboard/src/hooks/useUser.tsx (line 79-80)
query GetProfile {
  me { _id name username avatarURL email }
}
```

### 查詢伺服器
```graphql
# 來源: dashboard/src/graphql/queries/server.graphql
query Servers {
  servers {
    _id name provisioningStatus
    status { isOnline totalCPU totalMemory }
    providerInfo { icon name }
    continent country city
  }
}
```

### 購買伺服器（預設：騰訊雲日本）
```graphql
# 來源: dashboard/src/graphql/queries/server.graphql
query DedicatedServerPlans($provider: String!, $region: String!) {
  dedicatedServerPlans(provider: $provider, region: $region) {
    name price cpu memory disk
  }
}

# 來源: dashboard/src/graphql/mutations/server.graphql
# provider code: "TENCENT" (見 dashboard ServerDetail.tsx:54)
# 需動態查詢 region 和 plan
mutation RentServer($provider: String!, $region: String!, $plan: String!) {
  rentServer(provider: $provider, region: $region, plan: $plan) { _id }
}
```

### AI Hub Key
```graphql
# 來源: backend/internal/gateway/graphql/aihub.graphqls:19
mutation CreateAIHubKey($alias: String) {
  createAIHubKey(alias: $alias) {
    key { keyID alias }
    apiKey  # 實際的 API Key 值（僅建立時回傳）
  }
}
```

### 部署 Template
```graphql
# 來源: dashboard/src/graphql/mutations/template.graphql
# template code: "VTZ4FX"（從檔名 zeabur-template-openclaw-VTZ4FX.yaml 取得）
mutation DeployTemplate($code: String, $variables: Map, $region: String) {
  deployTemplate(code: $code, variables: $variables, region: $region) { _id }
}
```

## 實作步驟

### Step 1: 初始化 Astro 專案
- `npm create astro@latest openclaw-deploy`
- 安裝 Tailwind CSS integration + React integration（for islands）
- 設定基本專案結構

### Step 2: Landing Page
- `src/pages/index.astro` — 主頁面
  - OpenClaw logo（`https://raw.githubusercontent.com/openclaw/openclaw/main/docs/assets/pixel-lobster.svg`）
  - 一行簡介 + 「Deploy to Zeabur」按鈕
  - 簡潔、深色現代設計
- `src/layouts/Layout.astro` — 基本 layout

### Step 3: GraphQL Client
- `src/lib/graphql.ts` — 輕量 GraphQL client（直接用 fetch，不用 Apollo）
  - `graphqlRequest(query, variables)` — 通用請求函數，自動帶 `credentials: 'include'`

### Step 4: 認證模組
- `src/lib/auth.ts`
  - `openLoginPopup()` — 開啟 zeabur.com/login 彈出視窗
  - `pollLoginStatus()` — polling `me` query 直到登入成功
  - `checkAuth()` — 檢查是否已登入

### Step 5: 部署流程 UI (React Island)
- `src/components/DeployFlow.tsx` — React 組件（Astro island `client:only="react"`）
  - 狀態機管理部署步驟：
    1. `idle` → 顯示 Deploy 按鈕
    2. `authenticating` → 彈出登入視窗 + polling
    3. `checking-servers` → 查詢伺服器
    4. `selecting-server` → 有伺服器時讓使用者選擇
    5. `buying-server` → 沒有伺服器時自動購買 + 等待就緒
    6. `configuring` → 顯示變數表單（Domain）
    7. `deploying` → 部署中
    8. `done` → 完成，顯示連結

### Step 6: 伺服器邏輯
- `src/lib/server.ts`
  - `fetchServers()` — 查詢現有伺服器
  - `fetchRegions()` — 查詢騰訊雲日本 region ID
  - `fetchPlans(region)` — 查詢方案列表
  - `find2c4gPlan(plans)` — 找到 2vCPU/4GB RAM 的方案（固定規格）
  - `rentServer(provider, region, plan)` — 購買伺服器
  - `waitForServerReady(serverId)` — polling 直到 `provisioningStatus` 完成

### Step 7: 部署邏輯
- `src/lib/deploy.ts`
  - `createAIHubKey()` — 產生 AI Hub Key
  - `deployOpenClaw(region, variables)` — 部署 OpenClaw 模板
    - template code: `"VTZ4FX"`
    - variables: `{ PUBLIC_DOMAIN?, ZEABUR_AI_HUB_API_KEY }`

## 關鍵參考檔案

| 用途 | 檔案路徑 |
|------|----------|
| 部署流程 UI 參考 | `dashboard/src/routes/deploy-template-v2.tsx` |
| GraphQL 部署 mutation | `dashboard/src/graphql/mutations/template.graphql` |
| GraphQL 伺服器 queries | `dashboard/src/graphql/queries/server.graphql` |
| GraphQL 伺服器 mutations | `dashboard/src/graphql/mutations/server.graphql` |
| Cookie 設定（SameSite=None） | `zeabur.com/pages/api/github/callback.tsx:54-56` |
| API endpoint | `api.zeabur.com/graphql`（見 `dashboard/src/App.tsx:247`） |
| AI Hub GraphQL schema | `backend/internal/gateway/graphql/aihub.graphqls` |
| OpenClaw template YAML | `zeabur-template/openclaw/zeabur-template-openclaw-VTZ4FX.yaml` |
| 騰訊雲 provider code | `"TENCENT"`（見 `dashboard/src/routes/servers/ServerDetail.tsx:54`） |

## 前置確認

1. ~~確認 AI Hub GraphQL mutation~~ → 已確認 `createAIHubKey(alias)` 存在
2. **確認騰訊雲日本的 region ID** — 需從 `DedicatedServerRegions(provider: "TENCENT")` query 取得，或在實作時動態查詢
3. **確認 template code** — 檔名中的 `VTZ4FX` 是否就是 deploy template 用的 code
4. **跨域 cookie 測試** — 需確認瀏覽器實際允許 `credentials: 'include'` 帶上 `.zeabur.com` cookie

## 驗證

1. `npm run dev` 本地開發測試
2. 確認 Landing Page 正確顯示
3. 使用 `zeabur-deploy` skill 部署到 Zeabur 平台
4. 測試彈出視窗登入流程
5. 測試查詢伺服器 API（跨域 cookie）
6. 測試伺服器購買流程
7. 測試完整部署流程
8. 確認部署完成後正確導向 dashboard

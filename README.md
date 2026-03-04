# FD 全局管控中心

SINOVALINK OS × 指挥台 双系统实时聚合管控台。

## 本地运行

```bash
npm install
npm run dev
```

## 部署到 Vercel

1. 把这个文件夹推送到 GitHub 新仓库
2. 打开 vercel.com → New Project → 选择该仓库
3. Framework Preset 选 **Vite**
4. 直接点 Deploy，完成

## Firebase 集合说明

自动读取：
- `artifacts/default-app-id/public/data/clients` （指挥台客户）
- `artifacts/default-app-id/public/data/tasks` （指挥台任务）
- `artifacts/sinovalink-crm/public/data/leads` （OS线索）
- `artifacts/sinovalink-crm/public/data/campaigns` （OS战役）

自动写入（新建集合）：
- `artifacts/sinovalink-crm/public/data/fd_notes` （FD备注）
- `artifacts/sinovalink-crm/public/data/fd_tasks` （FD自建任务）

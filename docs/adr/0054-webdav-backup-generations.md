# WebDAV 备份的世代、绑定与清理

2026-12-04，注释清理（#852）第 6 个 PR（electron）。

## 背景

cloud-backup-controller.ts 与 webdav-backup-service.ts 共同决定云书标识、父世代和失败归因。单看网络请求，无法判断哪些值由作者填写，也无法判断清理失败后一次备份是否已经完成。

## 决定

账号及父世代取自主进程，作者选择云书标识。根据已经完成的校验定位错误，区分凭据输入、云书标识和远端世代损坏。以父世代集合识别同父分支，只在计算分组键时排序，清单保留原顺序。远端世代和绑定已经提交后，暂存目录清理失败不改变操作结果。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/controllers/cloud-backup-controller.ts`

- `removeStagingRoot`：暂存目录清理是尽力而为：远端代与绑定可能已提交，清理失败（如 Windows 上 杀软/索引器短暂占用刚上传的归档导致 EBUSY/EPERM）不得改写已完成的结果。
- 地址已先核过，这里不合规的是用户名或密码（例如粘贴带进来的控制字符）。
- 账号与父世代都来自主进程，作者手填的只有云书标识。
- 地址连接时已核过，这里不合规的只会是作者手填的云书标识。
- 这个世代是从列表里选的，地址已连通过；回应不对是这个世代在云端的文件坏了。

### `electron/controllers/project-controller.ts`

- 只有确认项目目录已不存在，才能清除相应云备份绑定。（原文：Called only after the project directory is confirmed absent.）

### `electron/services/webdav-backup-service.ts`

- `siblingKey`：分组键按排序副本计算：父集合相同、点选顺序不同的两个副本仍是同父分支；manifest 与公开字段保持原顺序。

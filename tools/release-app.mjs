#!/usr/bin/env node
// --apk <正式包> --tag <App 标签> [--name ...] [--note ...] [--body-file ...]
// 复用已构建的 prodRelease。--dry 验证包，不创建暂存目录或上传。
import {publishApplication} from './lib/app-release.mjs';
await publishApplication(true);

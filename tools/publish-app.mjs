#!/usr/bin/env node
// --version x.y.z --code N [--tag ...] [--skip-build] [--dry] [--no-upload] [--no-push]
// --dry 仅列出计划。--no-upload 只在本地构建和暂存，不改线上清单。
import {publishApplication} from './lib/app-release.mjs';
await publishApplication(false);

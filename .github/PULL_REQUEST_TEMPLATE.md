## Summary

Describe the changes in this pull request and why they are needed.

## Verification Checklist

- [ ] `npm run typecheck` passes with zero errors
- [ ] `npm test` passes all test suites under Electron ABI
- [ ] `npm run build` completes cleanly
- [ ] Browser panes continue using DOM `<webview>` (no `WebContentsView`)
- [ ] No background Windows LOLBin spawns (`powershell.exe`, `reg.exe`, `taskkill.exe`) introduced

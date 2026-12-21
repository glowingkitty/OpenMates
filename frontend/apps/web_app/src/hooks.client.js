// Import only the setup module to trigger i18n initialization.
// The i18n system (register + init) runs synchronously when setup.ts is imported
// This ensures translations are available when components try to use them
// We import setupI18n but don't call it - just importing it runs the init code
import '@repo/ui/i18n/setup';
import { installOutdatedCodeRecovery } from '$lib/appShellCache';
import { startShellStartTimes } from '$lib/shellStartTimes';

// Apple app only: the cold/warm start timeline starts with the first page script.
startShellStartTimes();

// A failed load of an outdated code file reloads once instead of showing an
// error page (TASK-6546; owner report on TestFlight 118).
installOutdatedCodeRecovery();

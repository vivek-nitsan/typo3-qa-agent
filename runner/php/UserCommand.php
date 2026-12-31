<?php

declare(strict_types=1);

namespace Nitsan\QaAgent\Command;

use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use TYPO3\CMS\Backend\Module\ModuleRegistry;
use TYPO3\CMS\Core\Core\Bootstrap;
use TYPO3\CMS\Core\Core\Environment;
use TYPO3\CMS\Core\Crypto\PasswordHashing\PasswordHashFactory;
use TYPO3\CMS\Core\Database\ConnectionPool;
use TYPO3\CMS\Core\DataHandling\DataHandler;
use TYPO3\CMS\Core\Site\SiteFinder;
use TYPO3\CMS\Core\Utility\GeneralUtility;

final class UserCommand extends Command
{
    private const MARKER = '[QA-AGENT]';

    public function __construct(
        private readonly DiscoverCommand $discoverCommand,
        private readonly ?ModuleRegistry $moduleRegistry = null,
    ) {
        parent::__construct();
    }

    protected function configure(): void
    {
        $this
            ->setDescription('Create a QA backend user (admin or editor) if it does not exist; refused in Production')
            ->addOption('username', 'u', InputOption::VALUE_REQUIRED, 'Backend username', 'qa_bot')
            ->addOption('role', null, InputOption::VALUE_REQUIRED, 'Role: admin | editor', 'admin')
            ->addOption('password-stdin', null, InputOption::VALUE_NONE, 'Read the password from stdin')
            ->addOption('generate', null, InputOption::VALUE_NONE, 'Generate a random password and return it once')
            ->addOption('webmount', null, InputOption::VALUE_REQUIRED, 'Editor webmount: comma-separated page UIDs (default: site root pages)')
            ->addOption('reset-password', null, InputOption::VALUE_NONE, 'Reset the password of an existing user created by qa:user');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        if (Environment::getContext()->isProduction()) {
            return $this->fail($output, 'Refusing to create or change QA backend users in Production context.');
        }
        try {
            $username = trim((string)$input->getOption('username'));
            $role = strtolower(trim((string)$input->getOption('role')));
            $fromStdin = (bool)$input->getOption('password-stdin');
            $generate = (bool)$input->getOption('generate');
            $reset = (bool)$input->getOption('reset-password');

            if (!preg_match('/^[A-Za-z0-9][A-Za-z0-9_.-]{0,49}$/', $username)) {
                return $this->fail($output, 'Invalid username. Use 1-50 letters, digits, "_", "." or "-", starting with a letter or digit.');
            }
            if (!in_array($role, ['admin', 'editor'], true)) {
                return $this->fail($output, 'Invalid role. Use --role=admin or --role=editor.');
            }
            if ($fromStdin && $generate) {
                return $this->fail($output, 'Use either --password-stdin or --generate, not both.');
            }

            Bootstrap::initializeBackendAuthentication();
            $existing = $this->find('be_users', 'username', $username);
            if ($existing !== null) {
                $existingRole = (int)$existing['admin'] === 1 ? 'admin' : 'editor';
                if (!$reset) {
                    $result = [
                        'ok' => true,
                        'status' => 'exists',
                        'uid' => (int)$existing['uid'],
                        'username' => (string)$existing['username'],
                        'role' => $existingRole,
                        'disabled' => (int)$existing['disable'] === 1,
                    ];
                    if ($existingRole !== $role) {
                        $result['warning'] = 'Existing user has a different role; it was not changed.';
                    }
                    if ($role === 'editor') {
                        $group = $this->find('be_groups', 'title', 'QA Editors');
                        if ($group !== null) {
                            $result['groupUid'] = (int)$group['uid'];
                        }
                    }
                    return $this->emit($output, $result);
                }
                if (($existing['realName'] ?? '') !== 'QA Agent') {
                    return $this->fail($output, 'Refusing to reset the password of a user that was not created by qa:user.');
                }
                if ($existingRole !== $role) {
                    return $this->fail($output, 'Refusing to reset the password: existing user has a different role.');
                }
            }

            if ($fromStdin) {
                $password = stream_get_contents(STDIN);
                $password = $password === false ? '' : preg_replace('/\r?\n$/', '', $password);
            } else {
                $generate = true;
                $password = 'Qa9!' . rtrim(strtr(base64_encode(random_bytes(24)), '+/', '-_'), '=');
            }
            if (strlen((string)$password) < 12) {
                return $this->fail($output, 'The password must be at least 12 characters long.');
            }
            $password = (string)$password;

            if ($existing !== null) {
                $uid = (int)$existing['uid'];
                $dh = GeneralUtility::makeInstance(DataHandler::class);
                $dh->start(['be_users' => [$uid => ['password' => $password]]], []);
                $dh->process_datamap();
                if ($dh->errorLog !== []) {
                    return $this->fail($output, 'Could not reset password: ' . implode('; ', $dh->errorLog));
                }
                $this->verifyPassword($username, $password);
                $result = ['ok' => true, 'status' => 'password-reset', 'uid' => $uid, 'username' => $username, 'role' => (int)$existing['admin'] === 1 ? 'admin' : 'editor'];
                if ($generate) {
                    $result['password'] = $password;
                }
                return $this->emit($output, $result);
            }

            $groupUid = null;
            if ($role === 'editor') {
                $groupUid = $this->ensureEditorGroup((string)($input->getOption('webmount') ?? ''));
            }

            $record = [
                'pid' => 0,
                'username' => $username,
                'password' => $password,
                'realName' => 'QA Agent',
                'admin' => $role === 'admin' ? 1 : 0,
                'usergroup' => $groupUid !== null ? (string)$groupUid : '',
                'disable' => 0,
            ];
            if (isset($GLOBALS['TCA']['be_users']['columns']['description'])) {
                $record['description'] = self::MARKER . ' Automated QA backend user';
            }
            $uid = $this->create('be_users', $record);
            $this->verifyPassword($username, $password);

            $result = [
                'ok' => true,
                'status' => 'created',
                'uid' => $uid,
                'username' => $username,
                'role' => $role,
            ];
            if ($groupUid !== null) {
                $result['groupUid'] = $groupUid;
                $group = $this->find('be_groups', 'uid', (string)$groupUid);
                $result['webmounts'] = (string)($group['db_mountpoints'] ?? '');
            }
            if ($generate) {
                $result['password'] = $password;
            }
            return $this->emit($output, $result);
        } catch (\Throwable $e) {
            return $this->fail($output, $e->getMessage());
        }
    }

    private function ensureEditorGroup(string $webmount): int
    {
        $mounts = [];
        if (trim($webmount) !== '') {
            foreach (GeneralUtility::intExplode(',', $webmount, true) as $id) {
                if ($id > 0 && $this->find('pages', 'uid', (string)$id) !== null) {
                    $mounts[] = $id;
                } else {
                    throw new \RuntimeException('Invalid webmount page UID: ' . $id);
                }
            }
        } else {
            try {
                foreach (GeneralUtility::makeInstance(SiteFinder::class)->getAllSites() as $site) {
                    $root = (int)$site->getRootPageId();
                    if ($root > 0) {
                        $mounts[] = $root;
                    }
                }
            } catch (\Throwable $e) {
                // Fall back to top-level pages below.
            }
            if ($mounts === []) {
                foreach (GeneralUtility::makeInstance(ConnectionPool::class)->getConnectionForTable('pages')
                    ->select(['uid'], 'pages', ['pid' => 0, 'deleted' => 0])->fetchAllAssociative() as $row) {
                    $mounts[] = (int)$row['uid'];
                }
            }
        }
        $mounts = array_values(array_unique($mounts));

        $tables = array_values(array_unique(array_merge(['pages', 'tt_content'], $this->discoverCommand->getTestableRecordTableNames())));
        $editable = $tables;
        // Shared file metadata is readable; never grant access to backend users or groups.
        $select = array_values(array_unique(array_merge($tables, ['sys_file', 'sys_file_metadata'])));
        $editable[] = 'sys_file_reference';
        $select[] = 'sys_file_reference';
        $editable = array_values(array_filter(array_unique($editable), static fn(string $t): bool =>
            isset($GLOBALS['TCA'][$t]) && !str_starts_with($t, 'be_') && !(bool)($GLOBALS['TCA'][$t]['ctrl']['adminOnly'] ?? false)));

        $exclude = [];
        $explicit = [];
        foreach ($select as $table) {
            foreach ($GLOBALS['TCA'][$table]['columns'] ?? [] as $field => $col) {
                if (!empty($col['exclude'])) {
                    $exclude[] = $table . ':' . $field;
                }
                if (($col['config']['authMode'] ?? '') === 'explicitAllow'
                    && in_array($table, ['tt_content', 'pages'], true)) {
                    foreach ($col['config']['items'] ?? [] as $item) {
                        $value = is_array($item) ? ($item['value'] ?? $item[1] ?? null) : null;
                        if (is_scalar($value) && (string)$value !== '' && (string)$value !== '--div--') {
                            $explicit[] = $table . ':' . $field . ':' . $value . ':ALLOW';
                        }
                    }
                }
            }
        }

        $modules = [];
        if ($this->moduleRegistry !== null) {
            $wanted = ['dashboard', 'web', 'content', 'web_layout', 'web_list', 'records', 'web_view', 'web_info', 'media', 'file', 'media_management', 'file_FilelistList', 'file_list', 'user', 'user_setup', 'user_settings'];
            foreach ($this->moduleRegistry->getModules() as $module) {
                if (in_array($module->getIdentifier(), $wanted, true)) {
                    $modules[] = $module->getIdentifier();
                }
            }
        }
        if ($modules === []) {
            $modules = ['web', 'web_layout', 'web_list'];
        }

        $pageTypes = [];
        foreach ($GLOBALS['TCA']['pages']['columns']['doktype']['config']['items'] ?? [] as $item) {
            if (is_array($item)) {
                $value = $item['value'] ?? $item[1] ?? null;
                if (in_array((string)$value, ['1', '254', '199'], true)) {
                    $pageTypes[] = (string)$value;
                }
            }
        }

        $groupData = [
            'title' => 'QA Editors',
            'description' => self::MARKER . ' Editor group for QA permission testing',
            'tables_modify' => implode(',', $editable),
            'tables_select' => implode(',', array_values(array_diff(array_unique($select), $editable))),
            'non_exclude_fields' => implode(',', array_unique($exclude)),
            'explicit_allowdeny' => implode(',', array_unique($explicit)),
            'db_mountpoints' => implode(',', $mounts),
            'groupMods' => implode(',', array_unique($modules)),
            'pagetypes_select' => implode(',', array_values(array_unique($pageTypes ?: ['1', '254']))),
            'hidden' => 0,
        ];

        $group = $this->find('be_groups', 'title', 'QA Editors');
        if ($group !== null) {
            $groupUid = (int)$group['uid'];
            if ((string)($group['description'] ?? '') !== $groupData['description']) {
                throw new \RuntimeException('A group named "QA Editors" already exists and was not created by qa:user. Rename it or remove it first.');
            }
        } else {
            $groupUid = $this->create('be_groups', ['pid' => 0] + $groupData);
        }

        if ($group !== null && trim($webmount) === '') {
            // Existing group keeps its mounts unless an explicit webmount was given.
            $groupData['db_mountpoints'] = (string)$group['db_mountpoints'];
            $mounts = GeneralUtility::intExplode(',', (string)$group['db_mountpoints'], true);
        }
        if ($group !== null) {
            $dh = GeneralUtility::makeInstance(DataHandler::class);
            $dh->start(['be_groups' => [$groupUid => $groupData]], []);
            $dh->process_datamap();
            if ($dh->errorLog !== []) {
                throw new \RuntimeException('Could not update QA Editors group: ' . implode('; ', $dh->errorLog));
            }
        }

        $languages = [-1, 0];
        try {
            foreach (GeneralUtility::makeInstance(SiteFinder::class)->getAllSites() as $site) {
                foreach ($site->getLanguages() as $language) {
                    $languages[] = (int)$language->getLanguageId();
                }
            }
        } catch (\Throwable $e) {
        }
        $conn = GeneralUtility::makeInstance(ConnectionPool::class)->getConnectionForTable('be_groups');
        $conn->update('be_groups', ['allowed_languages' => implode(',', array_unique($languages))], ['uid' => $groupUid]);

        // Give the editor group page permissions on the mounted tree without replacing another group's permissions.
        $pages = GeneralUtility::makeInstance(ConnectionPool::class)->getConnectionForTable('pages');
        $queue = $mounts;
        $seen = [];
        while ($queue !== []) {
            $pid = (int)array_shift($queue);
            if ($pid <= 0 || isset($seen[$pid])) {
                continue;
            }
            $seen[$pid] = true;
            $page = $pages->select(['uid', 'perms_groupid', 'perms_group', 'perms_everybody'], 'pages', ['uid' => $pid, 'deleted' => 0])->fetchAssociative();
            if ($page) {
                $gid = (int)$page['perms_groupid'];
                if ($gid === 0 || $gid === $groupUid || (int)$page['perms_group'] === 0) {
                    $update = ['perms_groupid' => $groupUid, 'perms_group' => 31];
                } else {
                    // Preserve permissions already assigned to another group; open read access and let the QA group edit
                    // by granting the page to everyone in this non-production environment only when needed.
                    $update = ['perms_everybody' => ((int)$page['perms_everybody']) | 31];
                }
                $pages->update('pages', $update, ['uid' => $pid]);
            }
            foreach ($pages->select(['uid'], 'pages', ['pid' => $pid, 'deleted' => 0])->fetchAllAssociative() as $child) {
                $queue[] = (int)$child['uid'];
            }
        }

        return $groupUid;
    }

    private function create(string $table, array $record): int
    {
        $key = 'NEW' . bin2hex(random_bytes(8));
        $dh = GeneralUtility::makeInstance(DataHandler::class);
        $dh->start([$table => [$key => $record]], []);
        $dh->process_datamap();
        if ($dh->errorLog !== []) {
            throw new \RuntimeException('Could not create ' . $table . ': ' . implode('; ', $dh->errorLog));
        }
        $uid = (int)($dh->substNEWwithIDs[$key] ?? 0);
        if ($uid <= 0) {
            throw new \RuntimeException('Could not create ' . $table . '.');
        }
        return $uid;
    }

    private function find(string $table, string $field, string $value): ?array
    {
        $conn = GeneralUtility::makeInstance(ConnectionPool::class)->getConnectionForTable($table);
        $row = $conn->select(['*'], $table, [$field => $value, 'deleted' => 0])->fetchAssociative();
        return $row ?: null;
    }

    private function verifyPassword(string $username, string $password): void
    {
        $row = $this->find('be_users', 'username', $username);
        $hash = (string)($row['password'] ?? '');
        $factory = GeneralUtility::makeInstance(PasswordHashFactory::class);
        if ($hash === '' || !$factory->get($hash, 'BE')->checkPassword($password, $hash)) {
            throw new \RuntimeException('The password was not stored as provided. Check the TYPO3 password policy.');
        }
    }

    private function emit(OutputInterface $output, array $result): int
    {
        $output->writeln((string)json_encode($result, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
        return Command::SUCCESS;
    }

    private function fail(OutputInterface $output, string $error): int
    {
        $output->writeln((string)json_encode(['ok' => false, 'error' => $error], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
        return Command::FAILURE;
    }
}

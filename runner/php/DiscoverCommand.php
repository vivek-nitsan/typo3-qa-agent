<?php

declare(strict_types=1);

namespace Nitsan\QaAgent\Command;

use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use TYPO3\CMS\Backend\Module\ModuleRegistry;
use Nitsan\QaAgent\PageAvailability;
use TYPO3\CMS\Core\Core\Environment;
use TYPO3\CMS\Core\Database\ConnectionPool;
use TYPO3\CMS\Core\Information\Typo3Version;
use TYPO3\CMS\Core\Localization\LanguageServiceFactory;
use TYPO3\CMS\Core\Package\PackageManager;
use TYPO3\CMS\Core\Site\SiteFinder;
use TYPO3\CMS\Core\Utility\GeneralUtility;

final class DiscoverCommand extends Command
{
    private const CORE_CTYPES = [
        'header', 'text', 'textpic', 'textmedia', 'image', 'bullets',
        'table', 'uploads', 'menu_abstract', 'menu_categorized_content',
        'menu_categorized_pages', 'menu_pages', 'menu_recently_updated',
        'menu_related_pages', 'menu_section', 'menu_section_pages',
        'menu_sitemap', 'menu_sitemap_pages', 'menu_subpages',
        'shortcut', 'list', 'div', 'html',
    ];

    private const EXCLUDED_RECORD_TABLES = [
        'pages', 'tt_content', 'fe_sessions', 'fe_users', 'fe_groups',
    ];

    private const ALLOWED_SYS_TABLES = [
        'sys_category',
    ];

    public function __construct(
        private readonly ?ModuleRegistry $moduleRegistry = null,
    ) {
        parent::__construct();
    }

    protected function configure(): void
    {
        $this
            ->setDescription('Discover TYPO3 version, sites, CTypes, plugins, FlexForms, TCA record tables, extensions, modules, and optional BE user permissions')
            ->addOption('json', null, InputOption::VALUE_NONE, 'Output result as JSON (default)')
            ->addOption('user', 'u', InputOption::VALUE_OPTIONAL, 'Backend username to inspect permissions for')
            ->addOption('pid', 'p', InputOption::VALUE_OPTIONAL, 'QA parent page UID used to resolve page TSconfig (default: first site root)');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $version = GeneralUtility::makeInstance(Typo3Version::class);
        $langService = null;
        try {
            $langFactory = GeneralUtility::makeInstance(LanguageServiceFactory::class);
            $langService = $langFactory->create('default');
        } catch (\Throwable) {
            // Fall back to raw labels
        }

        $translate = static function (?string $label) use ($langService): string {
            if ($label === null || $label === '') {
                return '';
            }
            if ($langService !== null && str_starts_with($label, 'LLL:')) {
                try {
                    $translated = $langService->sL($label);
                    if ($translated !== '') {
                        return $translated;
                    }
                } catch (\Throwable) {
                    // ignore
                }
            }
            return $label;
        };

        $data = [
            'schemaVersion' => '1.1',
            'discoveredAt' => gmdate('c'),
            'typo3Version' => $version->getVersion(),
            'majorVersion' => $version->getMajorVersion(),
            'phpVersion' => PHP_VERSION,
            'applicationContext' => (string)Environment::getContext(),
            'isProduction' => Environment::getContext()->isProduction(),
            'sites' => $this->discoverSites(),
            'contentElements' => $this->discoverContentElements($translate),
            'plugins' => $this->discoverPlugins($translate),
            'recordTables' => $this->discoverRecordTables($translate),
            'extensions' => $this->discoverExtensions(),
            'modules' => $this->discoverModules($translate),
            'userPermissions' => null,
        ];

        $data = $this->annotateSources($data);

        $username = $input->getOption('user');
        if (is_string($username) && $username !== '') {
            $data['userPermissions'] = $this->discoverUserPermissions($username);
        }

        $data = GeneralUtility::makeInstance(PageAvailability::class)->add($data, $input->getOption('pid'));

        // String fields must never be null (e.g. an extension without a title in composer.json / ext_emconf.php).
        $data = $this->normalizeStrings($data);
        $output->writeln((string)json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
        return Command::SUCCESS;
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    private function discoverSites(): array
    {
        $result = [];
        try {
            $siteFinder = GeneralUtility::makeInstance(SiteFinder::class);
            foreach ($siteFinder->getAllSites() as $site) {
                $languages = [];
                foreach ($site->getAllLanguages() as $lang) {
                    $languages[] = [
                        'languageId' => $lang->getLanguageId(),
                        'title' => $lang->getTitle(),
                        'base' => (string)$lang->getBase(),
                        'locale' => (string)$lang->getLocale(),
                        'enabled' => $lang->enabled(),
                    ];
                }
                $result[] = [
                    'identifier' => $site->getIdentifier(),
                    'base' => (string)$site->getBase(),
                    'rootPageId' => $site->getRootPageId(),
                    'languages' => $languages,
                ];
            }
        } catch (\Throwable $e) {
            $result[] = ['error' => $e->getMessage()];
        }
        return $result;
    }

    /**
     * @param callable(?string): string $translate
     * @return array<int, array<string, mixed>>
     */
    private function discoverContentElements(callable $translate): array
    {
        $tca = $GLOBALS['TCA']['tt_content'] ?? [];
        $columns = $tca['columns'] ?? [];
        $types = $tca['types'] ?? [];
        $palettes = $tca['palettes'] ?? [];
        $ctypeItems = $columns['CType']['config']['items'] ?? [];

        $elements = [];
        foreach ($ctypeItems as $item) {
            $value = (string)($item['value'] ?? $item[1] ?? '');
            $label = $translate((string)($item['label'] ?? $item[0] ?? $value));
            if ($value === '' || $value === '--div--') {
                continue;
            }
            $group = (string)($item['group'] ?? 'default');
            $description = $translate((string)($item['description'] ?? ''));

            $typeConfig = $types[$value] ?? $types['1'] ?? [];
            $showitem = (string)($typeConfig['showitem'] ?? '');
            $overrides = is_array($typeConfig['columnsOverrides'] ?? null) ? $typeConfig['columnsOverrides'] : [];

            $fieldNames = $this->parseShowitemFields($showitem, $palettes);
            $fields = [];
            foreach ($fieldNames as $fieldName) {
                if (!isset($columns[$fieldName])) {
                    continue;
                }
                $col = $columns[$fieldName];
                if (isset($overrides[$fieldName]) && is_array($overrides[$fieldName])) {
                    $col = array_replace_recursive($col, $overrides[$fieldName]);
                }
                $fields[] = $this->summarizeField($fieldName, $col, $translate);
            }

            $elements[] = [
                'ctype' => $value,
                'label' => $label,
                'group' => $group,
                'description' => $description,
                'isCustom' => !in_array($value, self::CORE_CTYPES, true),
                'hasFlexForm' => $this->resolveFlexFormDsForCType($value, $tca) !== null,
                'fields' => $fields,
            ];
        }

        return $elements;
    }

    /**
     * @param callable(?string): string $translate
     * @return array<int, array<string, mixed>>
     */
    private function discoverPlugins(callable $translate): array
    {
        $tca = $GLOBALS['TCA']['tt_content'] ?? [];
        $columns = $tca['columns'] ?? [];
        $flexDs = $columns['pi_flexform']['config']['ds'] ?? [];
        $plugins = [];
        $seen = [];

        // 1. Legacy list_type plugins (TYPO3 12 & 13)
        $listItems = $columns['list_type']['config']['items'] ?? [];
        foreach ($listItems as $item) {
            $value = (string)($item['value'] ?? $item[1] ?? '');
            if ($value === '' || $value === '--div--') {
                continue;
            }
            $label = $translate((string)($item['label'] ?? $item[0] ?? $value));
            $dsPointer = $flexDs[$value . ',list'] ?? $flexDs[$value] ?? null;
            $seen['list:' . $value] = true;
            $plugins[] = [
                'registrationType' => 'list_type',
                'identifier' => $value,
                'ctype' => 'list',
                'listType' => $value,
                'label' => $label,
                'flexFormFields' => $this->parseFlexFormDs($dsPointer, $translate),
            ];
        }

        // 2. CType-based plugins (TYPO3 13 & 14)
        $ctypeItems = $columns['CType']['config']['items'] ?? [];
        foreach ($ctypeItems as $item) {
            $value = (string)($item['value'] ?? $item[1] ?? '');
            if ($value === '' || $value === '--div--' || in_array($value, self::CORE_CTYPES, true)) {
                continue;
            }
            $group = (string)($item['group'] ?? '');
            $dsPointer = $this->resolveFlexFormDsForCType($value, $tca);
            $isPlugin = $group === 'plugins' || $dsPointer !== null || str_contains($value, '_pi') || str_starts_with($value, 'news_');
            if (!$isPlugin) {
                continue;
            }
            if (isset($seen['ctype:' . $value])) {
                continue;
            }
            $seen['ctype:' . $value] = true;
            $label = $translate((string)($item['label'] ?? $item[0] ?? $value));
            $plugins[] = [
                'registrationType' => 'ctype',
                'identifier' => $value,
                'ctype' => $value,
                'listType' => null,
                'label' => $label,
                'flexFormFields' => $this->parseFlexFormDs($dsPointer, $translate),
            ];
        }

        return $plugins;
    }

    /**
     * Discovers all non-system TCA record tables (custom tx_* tables, tt_address, tx_news_domain_model_*, sys_category, etc.).
     *
     * @param callable(?string): string $translate
     * @return array<int, array<string, mixed>>
     */
    private function discoverRecordTables(callable $translate): array
    {
        $allTca = $GLOBALS['TCA'] ?? [];
        $tables = [];

        foreach ($allTca as $tableName => $tca) {
            if (!is_string($tableName) || !is_array($tca)) {
                continue;
            }
            if (!$this->isTestableRecordTable($tableName, $tca)) {
                continue;
            }

            $ctrl = is_array($tca['ctrl'] ?? null) ? $tca['ctrl'] : [];
            $columns = is_array($tca['columns'] ?? null) ? $tca['columns'] : [];
            $types = is_array($tca['types'] ?? null) ? $tca['types'] : [];
            $palettes = is_array($tca['palettes'] ?? null) ? $tca['palettes'] : [];

            // Pick default type (usually '0' or '1' or first key)
            $defaultTypeKey = isset($types['0']) ? '0' : (isset($types['1']) ? '1' : (string)array_key_first($types));
            $typeConfig = is_array($types[$defaultTypeKey] ?? null) ? $types[$defaultTypeKey] : [];
            $showitem = (string)($typeConfig['showitem'] ?? '');
            $overrides = is_array($typeConfig['columnsOverrides'] ?? null) ? $typeConfig['columnsOverrides'] : [];

            $fieldNames = $this->parseShowitemFields($showitem, $palettes);
            if ($fieldNames === []) {
                $fieldNames = array_keys($columns);
            }

            $fields = [];
            foreach ($fieldNames as $fieldName) {
                if (!isset($columns[$fieldName]) || !is_array($columns[$fieldName])) {
                    continue;
                }
                $col = $columns[$fieldName];
                if (isset($overrides[$fieldName]) && is_array($overrides[$fieldName])) {
                    $col = array_replace_recursive($col, $overrides[$fieldName]);
                }
                $fields[] = $this->summarizeField($fieldName, $col, $translate);
            }

            $ignorePageType = (bool)($ctrl['security']['ignorePageTypeRestriction'] ?? false);
            $rootLevel = (int)($ctrl['rootLevel'] ?? 0);
            $hiddenField = isset($ctrl['enablecolumns']['disabled']) ? (string)$ctrl['enablecolumns']['disabled'] : null;

            $tables[] = [
                'table' => $tableName,
                'title' => $translate((string)($ctrl['title'] ?? $tableName)),
                'isCustom' => str_starts_with($tableName, 'tx_') || $tableName === 'tt_address',
                'ctrl' => [
                    'label' => (string)($ctrl['label'] ?? 'uid'),
                    'labelAlt' => isset($ctrl['label_alt']) ? (string)$ctrl['label_alt'] : null,
                    'type' => isset($ctrl['type']) ? (string)$ctrl['type'] : null,
                    'hiddenField' => $hiddenField,
                    'deleteField' => isset($ctrl['delete']) ? (string)$ctrl['delete'] : null,
                    'sortby' => isset($ctrl['sortby']) ? (string)$ctrl['sortby'] : null,
                    'rootLevel' => $rootLevel,
                    'hideTable' => (bool)($ctrl['hideTable'] ?? false),
                    'ignorePageTypeRestriction' => $ignorePageType,
                ],
                'storage' => $rootLevel === 1 ? 'root' : ($ignorePageType ? 'any_page_or_folder' : 'sysfolder'),
                'typeKeys' => array_map('strval', array_keys($types)),
                'fields' => $fields,
            ];
        }

        usort($tables, static fn(array $a, array $b): int => strcmp((string)$a['table'], (string)$b['table']));
        return $tables;
    }

    /** @return string[] */
    public function getTestableRecordTableNames(): array
    {
        $names = [];
        foreach ($GLOBALS['TCA'] ?? [] as $tableName => $tca) {
            if (is_string($tableName) && is_array($tca) && $this->isTestableRecordTable($tableName, $tca)) {
                $names[] = $tableName;
            }
        }
        sort($names);
        return $names;
    }

    /**
     * @param array<string, mixed> $tca
     */
    private function isTestableRecordTable(string $tableName, array $tca): bool
    {
        if (in_array($tableName, self::EXCLUDED_RECORD_TABLES, true)) {
            return false;
        }
        $ctrl = is_array($tca['ctrl'] ?? null) ? $tca['ctrl'] : [];
        if ((bool)($ctrl['hideTable'] ?? false) || (bool)($ctrl['readOnly'] ?? false)) {
            return false;
        }
        if (str_starts_with($tableName, 'be_') || str_starts_with($tableName, 'cache_') || str_starts_with($tableName, 'cf_') || str_starts_with($tableName, 'index_')) {
            return false;
        }
        if (str_starts_with($tableName, 'sys_') && !in_array($tableName, self::ALLOWED_SYS_TABLES, true)) {
            return false;
        }
        if (str_starts_with($tableName, 'tx_impexp_') || str_starts_with($tableName, 'tx_rtehtmlarea_')) {
            return false;
        }
        if (!isset($tca['columns']) || !is_array($tca['columns']) || $tca['columns'] === []) {
            return false;
        }
        return true;
    }

    /**
     * @param array<string, mixed> $tca
     */
    private function resolveFlexFormDsForCType(string $ctype, array $tca): ?string
    {
        $overrideDs = $tca['types'][$ctype]['columnsOverrides']['pi_flexform']['config']['ds'] ?? null;
        if (is_string($overrideDs) && $overrideDs !== '') {
            return $overrideDs;
        }
        if (is_array($overrideDs)) {
            $first = $overrideDs['default'] ?? reset($overrideDs);
            if (is_string($first) && $first !== '') {
                return $first;
            }
        }

        $globalDs = $tca['columns']['pi_flexform']['config']['ds'] ?? [];
        if (is_array($globalDs)) {
            $candidate = $globalDs['*,' . $ctype] ?? $globalDs[$ctype] ?? null;
            if (is_string($candidate) && $candidate !== '') {
                return $candidate;
            }
        }

        return null;
    }

    /**
     * @param array<string, mixed> $palettes
     * @return array<int, string>
     */
    private function parseShowitemFields(string $showitem, array $palettes): array
    {
        $fields = [];
        $seen = [];
        $parts = array_map('trim', explode(',', $showitem));
        foreach ($parts as $part) {
            if ($part === '') {
                continue;
            }
            $segments = array_map('trim', explode(';', $part));
            $fieldName = $segments[0] ?? '';
            if ($fieldName === '' || $fieldName === '--div--' || $fieldName === '--linebreak--') {
                continue;
            }
            if ($fieldName === '--palette--') {
                $paletteName = $segments[2] ?? '';
                if ($paletteName !== '' && isset($palettes[$paletteName]['showitem'])) {
                    $paletteFields = $this->parseShowitemFields((string)$palettes[$paletteName]['showitem'], []);
                    foreach ($paletteFields as $pf) {
                        if (!isset($seen[$pf])) {
                            $seen[$pf] = true;
                            $fields[] = $pf;
                        }
                    }
                }
                continue;
            }
            if (!isset($seen[$fieldName])) {
                $seen[$fieldName] = true;
                $fields[] = $fieldName;
            }
        }
        return $fields;
    }

    /**
     * @param array<string, mixed> $col
     * @param callable(?string): string $translate
     * @return array<string, mixed>
     */
    private function summarizeField(string $name, array $col, callable $translate): array
    {
        $config = is_array($col['config'] ?? null) ? $col['config'] : [];
        $evalStr = (string)($config['eval'] ?? '');
        $evalList = array_values(array_filter(array_map('trim', explode(',', $evalStr))));
        $required = (bool)($config['required'] ?? false) || in_array('required', $evalList, true);

        $items = [];
        if (isset($config['items']) && is_array($config['items'])) {
            foreach ($config['items'] as $it) {
                if (!is_array($it)) {
                    continue;
                }
                $val = (string)($it['value'] ?? $it[1] ?? '');
                if ($val === '--div--') {
                    continue;
                }
                $items[] = [
                    'value' => $val,
                    'label' => $translate((string)($it['label'] ?? $it[0] ?? $val)),
                ];
            }
        }

        return [
            'name' => $name,
            'label' => $translate((string)($col['label'] ?? $name)),
            'type' => (string)($config['type'] ?? 'passthrough'),
            'renderType' => isset($config['renderType']) ? (string)$config['renderType'] : null,
            'required' => $required,
            'eval' => $evalList,
            'min' => $config['min'] ?? $config['range']['lower'] ?? null,
            'max' => $config['max'] ?? $config['range']['upper'] ?? null,
            'minitems' => $config['minitems'] ?? null,
            'maxitems' => $config['maxitems'] ?? null,
            'default' => $config['default'] ?? null,
            'enableRichtext' => (bool)($config['enableRichtext'] ?? false),
            'foreignTable' => isset($config['foreign_table']) ? (string)$config['foreign_table'] : null,
            'allowed' => isset($config['allowed']) ? (string)$config['allowed'] : null,
            'items' => $items,
        ];
    }

    /**
     * @param callable(?string): string $translate
     * @return array<int, array<string, mixed>>
     */
    private function parseFlexFormDs(mixed $dsPointer, callable $translate): array
    {
        if (!is_string($dsPointer) || $dsPointer === '') {
            return [];
        }

        $xmlContent = $dsPointer;
        if (str_starts_with($dsPointer, 'FILE:')) {
            $filePath = GeneralUtility::getFileAbsFileName(substr($dsPointer, 5));
            if ($filePath === '' || !is_file($filePath)) {
                return [];
            }
            $read = file_get_contents($filePath);
            if ($read === false) {
                return [];
            }
            $xmlContent = $read;
        }

        $parsed = GeneralUtility::xml2array($xmlContent);
        if (!is_array($parsed)) {
            return [];
        }

        $sheets = [];
        if (isset($parsed['sheets']) && is_array($parsed['sheets'])) {
            $sheets = $parsed['sheets'];
        } elseif (isset($parsed['ROOT'])) {
            $sheets = ['sDEF' => $parsed];
        }

        $fields = [];
        foreach ($sheets as $sheetName => $sheetDef) {
            if (is_string($sheetDef) && str_starts_with($sheetDef, 'FILE:')) {
                $sheetPath = GeneralUtility::getFileAbsFileName(substr($sheetDef, 5));
                if ($sheetPath !== '' && is_file($sheetPath)) {
                    $sheetDef = GeneralUtility::xml2array((string)file_get_contents($sheetPath));
                }
            }
            if (!is_array($sheetDef)) {
                continue;
            }
            $elements = $sheetDef['ROOT']['el'] ?? [];
            if (!is_array($elements)) {
                continue;
            }
            foreach ($elements as $elName => $elDef) {
                if (!is_array($elDef)) {
                    continue;
                }
                $inner = is_array($elDef['TCEforms'] ?? null) ? $elDef['TCEforms'] : $elDef;
                if (!isset($inner['config']) || !is_array($inner['config'])) {
                    continue;
                }
                $summary = $this->summarizeField((string)$elName, $inner, $translate);
                $summary['sheet'] = (string)$sheetName;
                $fields[] = $summary;
            }
        }

        return $fields;
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    /**
     * Replace null values of known string fields with an empty string (or a sensible fallback).
     *
     * @param mixed $value
     * @return mixed
     */
    private function normalizeStrings($value, ?string $key = null)
    {
        static $stringKeys = [
            'schemaVersion', 'discoveredAt', 'typo3Version', 'phpVersion', 'applicationContext',
            'identifier', 'base', 'locale', 'title', 'ctype', 'label', 'group', 'description',
            'listType', 'table', 'storage', 'name', 'type', 'renderType', 'foreignTable', 'allowed',
            'value', 'sheet', 'labelAlt', 'hiddenField', 'deleteField', 'sortby', 'registrationType',
            'key', 'composerName', 'version', 'parent', 'path', 'username',
        ];
        if (is_array($value)) {
            foreach ($value as $k => $v) {
                $value[$k] = $this->normalizeStrings($v, is_string($k) ? $k : $key);
            }
            return $value;
        }
        if ($value === null && $key !== null && in_array($key, $stringKeys, true)) {
            return '';
        }
        return $value;
    }

    private function annotateSources(array $data): array
    {
        $root = rtrim(Environment::getProjectPath(), '/');
        $readJson = static function (string $file): array {
            if (!is_file($file)) return [];
            $v = json_decode((string)file_get_contents($file), true);
            return is_array($v) ? $v : [];
        };
        $installedRaw = $readJson($root . '/vendor/composer/installed.json');
        $installed = [];
        foreach (($installedRaw['packages'] ?? $installedRaw) as $p) {
            if (is_array($p) && isset($p['name'])) $installed[(string)$p['name']] = $p;
        }
        $rootComposer = $readJson($root . '/composer.json');
        $pathPackages = [];
        foreach (($rootComposer['repositories'] ?? []) as $repo) {
            if (!is_array($repo) || ($repo['type'] ?? '') !== 'path') continue;
            foreach ((array)($repo['url'] ?? []) as $url) {
                if (!is_string($url)) continue;
                $pattern = str_starts_with($url, '/') ? $url : $root . '/' . $url;
                foreach ((glob(rtrim($pattern, '/')) ?: []) as $dir) {
                    $manifest = $readJson($dir . '/composer.json');
                    if (!empty($manifest['name'])) $pathPackages[(string)$manifest['name']] = true;
                }
            }
        }

        $ter = [];
        try {
            $pool = GeneralUtility::makeInstance(ConnectionPool::class);
            $qb = $pool->getQueryBuilderForTable('sys_registry');
            $registry = $qb->select('entry_namespace', 'entry_key', 'entry_value')->from('sys_registry')
                ->where($qb->expr()->like('entry_namespace', $qb->createNamedParameter('%extensionmanager%')))
                ->executeQuery()->fetchAllAssociative();
            foreach ($registry as $entry) {
                if (preg_match('/ter|download/i', (string)$entry['entry_namespace'] . ' ' . (string)$entry['entry_key'])) {
                    $value = @json_decode((string)$entry['entry_value'], true);
                    if (is_string($value)) $ter[$value] = true;
                }
            }
        } catch (\Throwable $e) {
            // No registry data is needed when paths already identify the source.
        }

        $packages = [];
        try {
            foreach (GeneralUtility::makeInstance(PackageManager::class)->getActivePackages() as $package) {
                $key = (string)$package->getPackageKey();
                $path = (string)$package->getPackagePath();
                $manifest = $readJson($path . 'composer.json');
                $name = (string)($manifest['name'] ?? '');
                $real = str_replace('\\', '/', (string)(realpath($path) ?: $path));
                $dist = (string)($installed[$name]['dist']['type'] ?? '');
                $isCore = str_starts_with($name, 'typo3/cms-')
                    || ($name === '' && (str_contains($real, '/typo3/sysext/') || (($package->isPartOfFactoryDefault() || $package->isProtected()) && !str_contains($real, '/typo3conf/ext/'))));
                if ($isCore) {
                    $source = 'core';
                } elseif ($dist === 'path' || isset($pathPackages[$name]) || preg_match('#/packages/[^/]+#', substr($real, strlen(realpath($root) ?: $root)))) {
                    $source = 'custom';
                } elseif (str_contains($path, '/typo3conf/ext/') || str_contains($real, '/typo3conf/ext/')) {
                    if (($installed[$name] ?? null) !== null || isset($ter[$key]) || is_file($path . '.ter') || is_file($path . 'ext_emconf_ter.php')) {
                        $source = 'third-party';
                    } else {
                        $source = 'custom';
                    }
                } elseif (isset($installed[$name]) || str_contains($path, '/vendor/')) {
                    $source = 'third-party';
                } else {
                    $base = rtrim(str_replace('\\', '/', (string)(realpath($root) ?: $root)), '/') . '/';
                    $source = str_starts_with($real, $base) && !str_contains($real, '/vendor/') ? 'custom' : 'third-party';
                }
                $prefixes = [];
                foreach (($manifest['autoload']['psr-4'] ?? []) as $prefix => $_) $prefixes[] = (string)$prefix;
                $packages[$key] = ['source' => $source, 'name' => $name, 'path' => $path, 'prefixes' => $prefixes];
            }
        } catch (\Throwable $e) {
            return $data;
        }

        $registered = [];
        foreach (($GLOBALS['TYPO3_CONF_VARS']['EXTCONF']['extbase']['extensions'] ?? []) as $ext => $conf) {
            foreach (($conf['plugins'] ?? []) as $pluginName => $plugin) {
                $controllers = array_keys($plugin['controllers'] ?? []);
                $owner = '';
                foreach ($controllers as $class) {
                    foreach ($packages as $key => $p) {
                        foreach ($p['prefixes'] as $prefix) {
                            if ($prefix !== '' && str_starts_with((string)$class, $prefix)) { $owner = $key; break 3; }
                        }
                    }
                }
                if ($owner === '') {
                    foreach (array_keys($packages) as $key) {
                        if (strtolower(str_replace('_', '', $key)) === strtolower(str_replace('_', '', (string)$ext))) { $owner = $key; break; }
                    }
                }
                if ($owner !== '') $registered[strtolower((string)$ext) . '_' . strtolower((string)$pluginName)] = $owner;
            }
        }

        // The configuration files tell which extension originally registers an item.
        $files = [];
        foreach ($packages as $key => $p) {
            $list = array_merge(
                [$p['path'] . 'ext_localconf.php', $p['path'] . 'ext_tables.php'],
                glob($p['path'] . 'Configuration/TCA/Overrides/*.php') ?: [],
                glob($p['path'] . 'Configuration/TCA/*.php') ?: []
            );
            if (is_dir($p['path'] . 'ContentBlocks')) {
                foreach (new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($p['path'] . 'ContentBlocks', \FilesystemIterator::SKIP_DOTS)) as $f) {
                    if ($f->getFilename() === 'config.yaml') $list[] = $f->getPathname();
                }
            }
            $text = '';
            foreach ($list as $f) {
                if (is_file($f) && filesize($f) < 2000000) $text .= (string)file_get_contents($f) . "\n";
            }
            $files[$key] = $text;
        }

        // Prefer non-core extensions when both mention the same identifier.
        $order = array_keys($packages);
        usort($order, static fn(string $a, string $b): int =>
            (($packages[$a]['source'] === 'core') <=> ($packages[$b]['source'] === 'core')) ?: strlen($b) <=> strlen($a));

        $findExtRef = static function ($value, bool $nonCoreOnly = false) use ($packages): string {
            if (!is_string($value)) return '';
            if (preg_match_all('/EXT:([A-Za-z0-9_-]+)\//', $value, $m)) {
                foreach ($m[1] as $key) {
                    if (isset($packages[$key]) && (!$nonCoreOnly || $packages[$key]['source'] !== 'core')) return $key;
                }
            }
            return '';
        };
        $byPrefix = static function (string $id) use ($order): string {
            $best = '';
            $norm = strtolower(str_replace('_', '', $id));
            foreach ($order as $key) {
                $candidates = [$key . '_', 'tx_' . $key . '_', strtolower(str_replace('_', '', $key)) . '_'];
                foreach ($candidates as $c) {
                    if (str_starts_with(strtolower($id), strtolower($c))) {
                        if ($best === '' || strlen($key) > strlen($best)) $best = $key;
                    }
                }
            }
            return $best;
        };

        $columns = $GLOBALS['TCA']['tt_content']['columns'] ?? [];
        $tcaItems = [];
        foreach (['CType', 'list_type'] as $field) {
            foreach (($columns[$field]['config']['items'] ?? []) as $item) {
                $value = (string)($item['value'] ?? $item[1] ?? '');
                if ($value !== '') $tcaItems[$field][$value] = $item;
            }
        }
        $groups = $columns['CType']['config']['itemGroups'] ?? [];

        $resolve = function (string $id, string $field) use ($registered, $tcaItems, $packages, $findExtRef, $byPrefix, $files, $order, $groups): string {
            if (isset($registered[strtolower($id)])) return $registered[strtolower($id)];
            $item = $tcaItems[$field][$id] ?? [];
            $parts = [];
            foreach (['label', 0, 'description', 'icon', 3] as $k) {
                if (isset($item[$k]) && is_string($item[$k])) $parts[] = $item[$k];
            }
            $group = (string)($item['group'] ?? '');
            foreach ($parts as $part) {
                $ref = $findExtRef($part);
                if ($ref !== '') return $ref;
            }
            foreach ([$group] as $g) {
                if (isset($packages[$g])) return $g;
                $ref = $findExtRef($groups[$g] ?? '');
                if ($ref !== '') return $ref;
            }
            $prefix = $byPrefix($id);
            if ($prefix !== '') return $prefix;

            $quoted = preg_quote($id, '/');
            foreach ($order as $key) {
                $text = $files[$key] ?? '';
                if (preg_match('/[\'"]' . $quoted . '[\'"]|name:\s*[^\n]*\/' . $quoted . '\s*$/m', $text)) {
                    if ($packages[$key]['source'] === 'core' || preg_match('/[\'"](?:value|ctype|CType|list_type)[\'"]\s*=>\s*[\'"]' . $quoted . '[\'"]|(?:addPlugin|addTcaSelectItem|registerPlugin)\s*\([^;]*[\'"]' . $quoted . '[\'"]|name:\s*[^\n]*\/' . $quoted . '/m', $text)) {
                        return $key;
                    }
                }
            }
            $ds = $this->resolveFlexFormDsForCType($id, $GLOBALS['TCA']['tt_content'] ?? []);
            $ref = $findExtRef($ds);
            if ($ref !== '') return $ref;
            return '';
        };

        foreach ($data['contentElements'] as &$ce) {
            $key = $resolve((string)$ce['ctype'], 'CType');
            if ($key === '' && empty($ce['isCustom'])) $key = isset($packages['frontend']) ? 'frontend' : 'core';
            $ce['extension'] = $key !== '' ? $key : 'unknown';
            $ce['source'] = $key !== '' ? ($packages[$key]['source'] ?? 'unknown') : (!empty($ce['isCustom']) ? 'custom' : 'core');
        }
        unset($ce);
        foreach ($data['plugins'] as &$plugin) {
            $key = $resolve((string)$plugin['identifier'], ($plugin['registrationType'] ?? '') === 'list_type' ? 'list_type' : 'CType');
            $plugin['extension'] = $key !== '' ? $key : 'unknown';
            $plugin['source'] = $key !== '' ? $packages[$key]['source'] : 'unknown';
        }
        unset($plugin);
        foreach ($data['recordTables'] as &$table) {
            $name = (string)$table['table'];
            $key = '';
            // Prefer the extension that owns the table definition.
            foreach ($order as $candidate) {
                if (!in_array($candidate, array_keys($packages), true)) continue;
            }
            foreach ($packages as $candidate => $p) {
                if (is_file($p['path'] . 'Configuration/TCA/' . $name . '.php')) { $key = $candidate; break; }
            }
            if ($key === '') $key = $byPrefix($name);
            if ($key === '') $key = $findExtRef($GLOBALS['TCA'][$name]['ctrl']['title'] ?? '');
            $table['extension'] = $key !== '' ? $key : 'unknown';
            $table['source'] = $key !== '' ? $packages[$key]['source'] : 'unknown';
        }
        unset($table);
        foreach ($data['extensions'] as &$ext) {
            if (isset($ext['key'], $packages[$ext['key']])) $ext['source'] = $packages[$ext['key']]['source'];
        }
        unset($ext);
        return $data;
    }

    private function discoverExtensions(): array
    {
        $result = [];
        try {
            $packageManager = GeneralUtility::makeInstance(PackageManager::class);
            foreach ($packageManager->getActivePackages() as $package) {
                $key = $package->getPackageKey();
                $meta = $package->getPackageMetaData();
                $composerManifest = $package->getValueFromComposerManifest();
                $composerName = is_object($composerManifest) && isset($composerManifest->name)
                    ? (string)$composerManifest->name
                    : $key;
                $result[] = [
                    'key' => $key,
                    'composerName' => $composerName,
                    'title' => (string)($meta->getTitle() ?? $key),
                    'version' => (string)($meta->getVersion() ?? ''),
                    'isCore' => $meta->getPackageType() === 'typo3-cms-framework' || str_starts_with($composerName, 'typo3/cms-'),
                ];
            }
        } catch (\Throwable $e) {
            $result[] = ['error' => $e->getMessage()];
        }
        return $result;
    }

    /**
     * @param callable(?string): string $translate
     * @return array<int, array<string, mixed>>
     */
    private function discoverModules(callable $translate): array
    {
        $result = [];
        try {
            if ($this->moduleRegistry !== null) {
                foreach ($this->moduleRegistry->getModules() as $module) {
                    $result[] = [
                        'identifier' => $module->getIdentifier(),
                        'parent' => $module->getParentIdentifier(),
                        'title' => $translate($module->getTitle()),
                        'path' => $module->getPath(),
                        'standalone' => $module->isStandalone(),
                    ];
                }
            }
        } catch (\Throwable $e) {
            $result[] = ['error' => $e->getMessage()];
        }
        return $result;
    }

    /**
     * @return array<string, mixed>
     */
    private function discoverUserPermissions(string $username): array
    {
        try {
            $conn = GeneralUtility::makeInstance(ConnectionPool::class)->getConnectionForTable('be_users');
            $user = $conn->select(['*'], 'be_users', ['username' => $username, 'deleted' => 0])->fetchAssociative();
            if ($user === false) {
                return ['found' => false, 'username' => $username];
            }

            $isAdmin = ((int)($user['admin'] ?? 0)) === 1;
            $groupIds = array_values(array_filter(array_map('intval', explode(',', (string)($user['usergroup'] ?? '')))));
            $allowedModules = array_values(array_filter(explode(',', (string)($user['userMods'] ?? ''))));
            $tablesModify = [];
            $tablesSelect = [];
            $explicitAllowDeny = [];
            $dbMountpoints = array_values(array_filter(array_map('intval', explode(',', (string)($user['db_mountpoints'] ?? '')))));

            if ($groupIds !== []) {
                $groupConn = GeneralUtility::makeInstance(ConnectionPool::class)->getConnectionForTable('be_groups');
                foreach ($groupIds as $gid) {
                    $grp = $groupConn->select(['*'], 'be_groups', ['uid' => $gid, 'deleted' => 0])->fetchAssociative();
                    if ($grp === false) {
                        continue;
                    }
                    $allowedModules = array_merge($allowedModules, array_filter(explode(',', (string)($grp['groupMods'] ?? ''))));
                    $tablesModify = array_merge($tablesModify, array_filter(explode(',', (string)($grp['tables_modify'] ?? ''))));
                    $tablesSelect = array_merge($tablesSelect, array_filter(explode(',', (string)($grp['tables_select'] ?? ''))));
                    $explicitAllowDeny = array_merge($explicitAllowDeny, array_filter(explode(',', (string)($grp['explicit_allowdeny'] ?? ''))));
                    $dbMountpoints = array_merge($dbMountpoints, array_filter(array_map('intval', explode(',', (string)($grp['db_mountpoints'] ?? '')))));
                }
            }

            return [
                'found' => true,
                'uid' => (int)$user['uid'],
                'username' => (string)$user['username'],
                'isAdmin' => $isAdmin,
                'disabled' => ((int)($user['disable'] ?? 0)) === 1,
                'groupIds' => $groupIds,
                'allowedModules' => array_values(array_unique($allowedModules)),
                'tablesModify' => array_values(array_unique($tablesModify)),
                'tablesSelect' => array_values(array_unique($tablesSelect)),
                'explicitAllowDeny' => array_values(array_unique($explicitAllowDeny)),
                'dbMountpoints' => array_values(array_unique($dbMountpoints)),
            ];
        } catch (\Throwable $e) {
            return ['found' => false, 'username' => $username, 'error' => $e->getMessage()];
        }
    }
}

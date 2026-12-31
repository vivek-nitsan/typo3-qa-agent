<?php

declare(strict_types=1);

namespace Nitsan\QaAgent\Command {

use TYPO3\CMS\Backend\Module\ModuleRegistry;
use Nitsan\QaAgent\PageAvailability;
use TYPO3\CMS\Core\Core\Environment;
use TYPO3\CMS\Core\Database\ConnectionPool;
use TYPO3\CMS\Core\Information\Typo3Version;
use TYPO3\CMS\Core\Localization\LanguageServiceFactory;
use TYPO3\CMS\Core\Package\PackageManager;
use TYPO3\CMS\Core\Site\SiteFinder;
use TYPO3\CMS\Core\Utility\GeneralUtility;

final class DiscoverCommand 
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
        
    }

    protected function configure(): void
    {
        $this
            ->setDescription('Discover TYPO3 version, sites, CTypes, plugins, FlexForms, TCA record tables, extensions, modules, and optional BE user permissions')
            ->addOption('json', null, InputOption::VALUE_NONE, 'Output result as JSON (default)')
            ->addOption('user', 'u', InputOption::VALUE_OPTIONAL, 'Backend username to inspect permissions for')
            ->addOption('pid', 'p', InputOption::VALUE_OPTIONAL, 'QA parent page UID used to resolve page TSconfig (default: first site root)');
    }

    public function execute(\QaHelperInput $input, \QaHelperOutput $output): int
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
        return 0;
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





}
namespace Nitsan\QaAgent\Command {

use TYPO3\CMS\Core\Core\Bootstrap;
use TYPO3\CMS\Core\Core\Environment;
use TYPO3\CMS\Core\Database\ConnectionPool;
use TYPO3\CMS\Core\DataHandling\DataHandler;
use TYPO3\CMS\Core\Utility\GeneralUtility;

final class FixtureCommand 
{
    protected function configure(): void
    {
        $this
            ->setDescription('Create tagged QA pages, sysfolders, CEs, or TCA records via DataHandler, or verify saved DB values')
            ->addOption('action', 'a', InputOption::VALUE_REQUIRED, 'Action: create-page | create-folder | create-ce | create-record | verify')
            ->addOption('run-id', 'r', InputOption::VALUE_OPTIONAL, 'QA run ID tag')
            ->addOption('pid', 'p', InputOption::VALUE_OPTIONAL, 'Parent page/folder UID (default: root page of the first site)')
            ->addOption('ctype', 'c', InputOption::VALUE_OPTIONAL, 'Content element CType', 'text')
            ->addOption('title', 't', InputOption::VALUE_OPTIONAL, 'Page/folder title or CE header')
            ->addOption('fields', 'f', InputOption::VALUE_OPTIONAL, 'JSON object of additional field values', '{}')
            ->addOption('table', null, InputOption::VALUE_OPTIONAL, 'TCA table name for create-record or verify', 'tt_content')
            ->addOption('uid', null, InputOption::VALUE_OPTIONAL, 'Record UID for verify action');
    }

    public function execute(\QaHelperInput $input, \QaHelperOutput $output): int
    {
        $action = (string)$input->getOption('action');

        if ($action === 'verify') {
            return $this->verifyRecord($input, $output);
        }

        if (Environment::getContext()->isProduction()) {
            $output->writeln((string)json_encode([
                'ok' => false,
                'error' => 'Refusing to write QA fixtures in Production context.',
            ]));
            return 1;
        }

        $runId = trim((string)$input->getOption('run-id'));
        if ($runId === '') {
            $output->writeln((string)json_encode([
                'ok' => false,
                'error' => '--run-id is required for write actions.',
            ]));
            return 1;
        }

        Bootstrap::initializeBackendAuthentication();
        $tag = '[QA-AGENT ' . $runId . ']';
        $siteFinder = GeneralUtility::makeInstance(\TYPO3\CMS\Core\Site\SiteFinder::class);
        if ($input->getOption('pid') === null) {
            $firstSite = reset($siteFinder->getAllSites());
            if (!$firstSite) {
                $output->writeln((string)json_encode(['ok' => false, 'error' => 'No TYPO3 site found. Pass --pid for a page inside a site.']));
                return 1;
            }
            $pid = $firstSite->getRootPageId();
        } else {
            $pid = (int)$input->getOption('pid');
        }
        $extraFields = json_decode((string)$input->getOption('fields'), true);
        if (!is_array($extraFields)) {
            $extraFields = [];
        }

        $dataHandler = GeneralUtility::makeInstance(DataHandler::class);
        $newKey = 'NEW_QA_' . bin2hex(random_bytes(4));

        if ($action === 'create-page' || $action === 'create-folder') {
            $isFolder = $action === 'create-folder';
            $title = trim((string)($input->getOption('title') ?? ''));
            if (!str_contains($title, $tag)) {
                $title = trim($tag . ' ' . ($title !== '' ? $title : ($isFolder ? 'QA Records Folder' : 'QA Test Page')));
            }
            $record = array_merge([
                'pid' => $pid,
                'doktype' => $isFolder ? 254 : 1,
                'hidden' => 0,
                'title' => $title,
            ], $extraFields);

            if (!$isFolder && !isset($record['slug'])) {
                $record['slug'] = '/qa-agent-' . strtolower(preg_replace('/[^a-zA-Z0-9-]+/', '-', $runId) ?? $runId);
            }

            $dataHandler->start(['pages' => [$newKey => $record]], []);
            $dataHandler->process_datamap();

            if ($dataHandler->errorLog !== []) {
                $output->writeln((string)json_encode(['ok' => false, 'errors' => $dataHandler->errorLog]));
                return 1;
            }

            $uid = (int)($dataHandler->substNEWwithIDs[$newKey] ?? 0);
            $siteInfo = null;
            try {
                $site = $siteFinder->getSiteByPageId($pid);
                $siteInfo = [
                    'identifier' => $site->getIdentifier(),
                    'base' => (string)$site->getBase(),
                    'rootPageId' => $site->getRootPageId(),
                    'languages' => [],
                ];
            } catch (\Throwable $e) {
                // The parent may intentionally be outside a configured site.
            }
            $actualSlug = $record['slug'] ?? null;
            if (!$isFolder && $uid > 0) {
                $stored = GeneralUtility::makeInstance(ConnectionPool::class)->getConnectionForTable('pages')
                    ->select(['slug'], 'pages', ['uid' => $uid])->fetchAssociative();
                if ($stored && isset($stored['slug'])) $actualSlug = $stored['slug'];
            }
            $output->writeln((string)json_encode([
                'ok' => true,
                'action' => $action,
                'site' => $siteInfo,
                'uid' => $uid,
                'pid' => $pid,
                'doktype' => $record['doktype'],
                'title' => $title,
                'slug' => $actualSlug,
            ], JSON_PRETTY_PRINT));
            return 0;
        }

        if ($action === 'create-ce') {
            $ctype = (string)$input->getOption('ctype');
            $header = trim((string)($input->getOption('title') ?? ''));
            if (!str_contains($header, $tag)) {
                $header = trim($tag . ' ' . ($header !== '' ? $header : $ctype));
            }
            $record = array_merge([
                'pid' => $pid,
                'colPos' => 0,
                'CType' => $ctype,
                'header' => $header,
                'hidden' => 0,
            ], $extraFields);

            $dataHandler->start(['tt_content' => [$newKey => $record]], []);
            $dataHandler->process_datamap();

            if ($dataHandler->errorLog !== []) {
                $output->writeln((string)json_encode(['ok' => false, 'errors' => $dataHandler->errorLog]));
                return 1;
            }

            $uid = (int)($dataHandler->substNEWwithIDs[$newKey] ?? 0);
            $output->writeln((string)json_encode([
                'ok' => true,
                'action' => 'create-ce',
                'uid' => $uid,
                'pid' => $pid,
                'ctype' => $ctype,
                'header' => $header,
            ], JSON_PRETTY_PRINT));
            return 0;
        }

        if ($action === 'create-record') {
            $table = (string)$input->getOption('table');
            if (!isset($GLOBALS['TCA'][$table])) {
                $output->writeln((string)json_encode(['ok' => false, 'error' => 'Unknown TCA table: ' . $table]));
                return 1;
            }
            $labelField = (string)($GLOBALS['TCA'][$table]['ctrl']['label'] ?? '');
            $record = array_merge(['pid' => $pid], $extraFields);
            if ($labelField !== '' && isset($record[$labelField]) && is_string($record[$labelField]) && !str_contains($record[$labelField], $tag)) {
                $record[$labelField] = trim($tag . ' ' . $record[$labelField]);
            }

            $dataHandler->start([$table => [$newKey => $record]], []);
            $dataHandler->process_datamap();

            if ($dataHandler->errorLog !== []) {
                $output->writeln((string)json_encode(['ok' => false, 'errors' => $dataHandler->errorLog]));
                return 1;
            }

            $uid = (int)($dataHandler->substNEWwithIDs[$newKey] ?? 0);
            $output->writeln((string)json_encode([
                'ok' => true,
                'action' => 'create-record',
                'table' => $table,
                'uid' => $uid,
                'pid' => $pid,
            ], JSON_PRETTY_PRINT));
            return 0;
        }

        $output->writeln((string)json_encode(['ok' => false, 'error' => 'Unknown action: ' . $action]));
        return 1;
    }

    private function verifyRecord(\QaHelperInput $input, \QaHelperOutput $output): int
    {
        $table = (string)$input->getOption('table');
        if (!isset($GLOBALS['TCA'][$table])) {
            $output->writeln((string)json_encode(['ok' => false, 'error' => 'Unknown TCA table: ' . $table]));
            return 1;
        }
        $uid = (int)$input->getOption('uid');
        if ($uid <= 0) {
            $output->writeln((string)json_encode(['ok' => false, 'error' => 'Valid --uid is required']));
            return 1;
        }

        $conn = GeneralUtility::makeInstance(ConnectionPool::class)->getConnectionForTable($table);
        $row = $conn->select(['*'], $table, ['uid' => $uid])->fetchAssociative();
        $output->writeln((string)json_encode([
            'ok' => $row !== false,
            'table' => $table,
            'uid' => $uid,
            'record' => $row !== false ? $row : null,
        ], JSON_PRETTY_PRINT));
        return 0;
    }
}





}
namespace Nitsan\QaAgent\Command {

use Doctrine\DBAL\ParameterType;
use TYPO3\CMS\Core\Core\Bootstrap;
use TYPO3\CMS\Core\Core\Environment;
use TYPO3\CMS\Core\Database\ConnectionPool;
use TYPO3\CMS\Core\DataHandling\DataHandler;
use TYPO3\CMS\Core\Utility\GeneralUtility;

final class CleanupCommand 
{
    protected function configure(): void
    {
        $this
            ->setDescription('Delete only TYPO3 records across all TCA tables tagged with [QA-AGENT <runId>] or tracked in a run manifest')
            ->addOption('run-id', 'r', InputOption::VALUE_REQUIRED, 'QA run ID to clean up')
            ->addOption('manifest', 'm', InputOption::VALUE_OPTIONAL, 'Path to qa-manifest.json listing created {table, uid} records')
            ->addOption('dry-run', null, InputOption::VALUE_NONE, 'List matching records without deleting')
            ->addOption('hard', null, InputOption::VALUE_NONE, 'Also remove soft-deleted rows from DB after DataHandler delete')
            ->addOption('json', null, InputOption::VALUE_NONE, 'Output JSON (default)');
    }

    public function execute(\QaHelperInput $input, \QaHelperOutput $output): int
    {
        if (Environment::getContext()->isProduction()) {
            $output->writeln((string)json_encode([
                'ok' => false,
                'error' => 'Refusing to clean up records in Production context.',
            ]));
            return 1;
        }

        $runId = trim((string)$input->getOption('run-id'));
        if ($runId === '' || strlen($runId) < 3) {
            $output->writeln((string)json_encode([
                'ok' => false,
                'error' => 'A valid --run-id (at least 3 chars) is required so only tagged QA records are deleted.',
            ]));
            return 1;
        }

        $dryRun = (bool)$input->getOption('dry-run');
        $hard = (bool)$input->getOption('hard');
        $manifestPath = (string)($input->getOption('manifest') ?? '');
        $tag = '[QA-AGENT ' . $runId . ']';
        $likePattern = '%' . $tag . '%';

        $pool = GeneralUtility::makeInstance(ConnectionPool::class);

        /** @var array<string, array<int, true>> $targetsByTable */
        $targetsByTable = [];

        // 1. Load records explicitly tracked in run manifest (if supplied)
        if ($manifestPath !== '' && is_file($manifestPath)) {
            $manifest = json_decode((string)file_get_contents($manifestPath), true);
            if (is_array($manifest) && ($manifest['runId'] ?? '') === $runId && is_array($manifest['records'] ?? null)) {
                foreach ($manifest['records'] as $entry) {
                    $tbl = (string)($entry['table'] ?? '');
                    $uid = (int)($entry['uid'] ?? 0);
                    if ($tbl !== '' && $uid > 0 && isset($GLOBALS['TCA'][$tbl])) {
                        $targetsByTable[$tbl][$uid] = true;
                    }
                }
            }
        }

        // 2. Find tagged pages & sysfolders
        $pageQb = $pool->getQueryBuilderForTable('pages');
        $pageQb->getRestrictions()->removeAll();
        $pageRows = $pageQb
            ->select('uid')
            ->from('pages')
            ->where($pageQb->expr()->like('title', $pageQb->createNamedParameter($likePattern, ParameterType::STRING)))
            ->executeQuery()
            ->fetchAllAssociative();

        $pageUids = [];
        foreach ($pageRows as $r) {
            $uid = (int)$r['uid'];
            $pageUids[] = $uid;
            $targetsByTable['pages'][$uid] = true;
        }
        if (isset($targetsByTable['pages'])) {
            $pageUids = array_values(array_unique(array_merge($pageUids, array_keys($targetsByTable['pages']))));
        }

        // 3. Find tagged tt_content (or CEs on QA pages)
        $ceQb = $pool->getQueryBuilderForTable('tt_content');
        $ceQb->getRestrictions()->removeAll();
        $ceOr = [
            $ceQb->expr()->like('header', $ceQb->createNamedParameter($likePattern, ParameterType::STRING)),
            $ceQb->expr()->like('bodytext', $ceQb->createNamedParameter($likePattern, ParameterType::STRING)),
        ];
        if ($pageUids !== []) {
            $ceOr[] = $ceQb->expr()->in('pid', array_map('strval', $pageUids));
        }
        foreach ($ceQb->select('uid')->from('tt_content')->where($ceQb->expr()->or(...$ceOr))->executeQuery()->fetchAllAssociative() as $r) {
            $targetsByTable['tt_content'][(int)$r['uid']] = true;
        }

        // 4. Scan all other TCA record tables for records in QA pages/folders or tagged in their ctrl.label field
        foreach ($GLOBALS['TCA'] as $tableName => $tca) {
            if (!is_string($tableName) || !is_array($tca) || $tableName === 'pages' || $tableName === 'tt_content') {
                continue;
            }
            if (str_starts_with($tableName, 'be_') || str_starts_with($tableName, 'cache_') || str_starts_with($tableName, 'cf_') || str_starts_with($tableName, 'index_')) {
                continue;
            }
            if (str_starts_with($tableName, 'sys_') && $tableName !== 'sys_category') {
                continue;
            }
            $labelField = (string)($tca['ctrl']['label'] ?? '');
            $labelColType = (string)($tca['columns'][$labelField]['config']['type'] ?? '');
            $canSearchLabel = $labelField !== '' && in_array($labelColType, ['input', 'text', 'slug', 'email'], true);

            if (!$canSearchLabel && $pageUids === []) {
                continue;
            }

            try {
                $qb = $pool->getQueryBuilderForTable($tableName);
                $qb->getRestrictions()->removeAll();
                $orConds = [];
                if ($canSearchLabel) {
                    $orConds[] = $qb->expr()->like($labelField, $qb->createNamedParameter($likePattern, ParameterType::STRING));
                }
                if ($pageUids !== []) {
                    $orConds[] = $qb->expr()->in('pid', array_map('strval', $pageUids));
                }
                if ($orConds === []) {
                    continue;
                }
                $rows = $qb->select('uid')->from($tableName)->where($qb->expr()->or(...$orConds))->executeQuery()->fetchAllAssociative();
                foreach ($rows as $r) {
                    $targetsByTable[$tableName][(int)$r['uid']] = true;
                }
            } catch (\Throwable) {
                // Skip tables without a backing DB table or without pid column
            }
        }

        // Convert sets to sorted int arrays, keeping 'pages' last for deletion order
        $foundByTable = [];
        foreach ($targetsByTable as $tbl => $uidMap) {
            $uids = array_keys($uidMap);
            sort($uids);
            if ($uids !== []) {
                $foundByTable[$tbl] = $uids;
            }
        }

        if ($dryRun) {
            $output->writeln((string)json_encode([
                'ok' => true,
                'dryRun' => true,
                'runId' => $runId,
                'tag' => $tag,
                'foundByTable' => $foundByTable,
                'pagesFound' => $foundByTable['pages'] ?? [],
                'contentElementsFound' => $foundByTable['tt_content'] ?? [],
                'deletedPages' => 0,
                'deletedContentElements' => 0,
                'deletedRecords' => 0,
            ], JSON_PRETTY_PRINT));
            return 0;
        }

        $errors = [];
        $cmd = [];
        // Queue non-page tables first, then pages
        foreach ($foundByTable as $tbl => $uids) {
            if ($tbl === 'pages') {
                continue;
            }
            foreach ($uids as $uid) {
                $cmd[$tbl][$uid]['delete'] = 1;
            }
        }
        foreach ($foundByTable['pages'] ?? [] as $uid) {
            $cmd['pages'][$uid]['delete'] = 1;
        }

        if ($cmd !== []) {
            Bootstrap::initializeBackendAuthentication();
            $dataHandler = GeneralUtility::makeInstance(DataHandler::class);
            if (property_exists($dataHandler, 'deleteTree')) {
                $dataHandler->deleteTree = true;
            }
            $dataHandler->start([], $cmd);
            $dataHandler->process_cmdmap();
            $errors = $dataHandler->errorLog;

            if ($hard) {
                foreach ($foundByTable as $tbl => $uids) {
                    if ($tbl === 'pages') {
                        continue;
                    }
                    $conn = $pool->getConnectionForTable($tbl);
                    foreach ($uids as $uid) {
                        $conn->delete($tbl, ['uid' => $uid]);
                    }
                }
                if (isset($foundByTable['pages'])) {
                    $pageConn = $pool->getConnectionForTable('pages');
                    foreach ($foundByTable['pages'] as $uid) {
                        $pageConn->delete('pages', ['uid' => $uid]);
                    }
                }
            }
        }

        $deletedByTable = array_map(static fn(array $uids): int => count($uids), $foundByTable);
        $deletedPages = $deletedByTable['pages'] ?? 0;
        $deletedCEs = $deletedByTable['tt_content'] ?? 0;
        $deletedOtherRecords = 0;
        foreach ($deletedByTable as $tbl => $cnt) {
            if ($tbl !== 'pages' && $tbl !== 'tt_content') {
                $deletedOtherRecords += $cnt;
            }
        }

        $output->writeln((string)json_encode([
            'ok' => $errors === [],
            'dryRun' => false,
            'hard' => $hard,
            'runId' => $runId,
            'tag' => $tag,
            'deletedPages' => $deletedPages,
            'deletedContentElements' => $deletedCEs,
            'deletedRecords' => $deletedOtherRecords,
            'deletedByTable' => $deletedByTable,
            'errors' => $errors,
        ], JSON_PRETTY_PRINT));

        return $errors === [] ? 0 : 1;
    }
}





}
namespace Nitsan\QaAgent\Command {

use TYPO3\CMS\Backend\Module\ModuleRegistry;
use TYPO3\CMS\Core\Core\Bootstrap;
use TYPO3\CMS\Core\Core\Environment;
use TYPO3\CMS\Core\Crypto\PasswordHashing\PasswordHashFactory;
use TYPO3\CMS\Core\Database\ConnectionPool;
use TYPO3\CMS\Core\DataHandling\DataHandler;
use TYPO3\CMS\Core\Site\SiteFinder;
use TYPO3\CMS\Core\Utility\GeneralUtility;

final class UserCommand 
{
    private const MARKER = '[QA-AGENT]';

    public function __construct(
        private readonly DiscoverCommand $discoverCommand,
        private readonly ?ModuleRegistry $moduleRegistry = null,
    ) {
        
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

    public function execute(\QaHelperInput $input, \QaHelperOutput $output): int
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
                $password = (string)($input->getOption("__stdin") ?? "");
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

    private function emit(\QaHelperOutput $output, array $result): int
    {
        $output->writeln((string)json_encode($result, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
        return 0;
    }

    private function fail(\QaHelperOutput $output, string $error): int
    {
        $output->writeln((string)json_encode(['ok' => false, 'error' => $error], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
        return 1;
    }
}





}
namespace Nitsan\QaAgent {

use Psr\EventDispatcher\EventDispatcherInterface;
use ReflectionProperty;
use TYPO3\CMS\Backend\Controller\ContentElement\NewContentElementController;
use TYPO3\CMS\Backend\Controller\Event\ModifyNewContentElementWizardItemsEvent;
use TYPO3\CMS\Backend\Utility\BackendUtility;
use TYPO3\CMS\Core\Core\Bootstrap;
use TYPO3\CMS\Core\DataHandling\PageDoktypeRegistry;
use TYPO3\CMS\Core\Http\ServerRequest;
use TYPO3\CMS\Core\Site\SiteFinder;
use TYPO3\CMS\Core\Utility\GeneralUtility;

final class PageAvailability
{
    public function add(array $data, mixed $requestedPid): array
    {
        Bootstrap::initializeBackendAuthentication();

        if ($requestedPid === null || $requestedPid === '') {
            $first = reset(GeneralUtility::makeInstance(SiteFinder::class)->getAllSites());
            if (!$first) {
                return $data;
            }
            $pid = $first->getRootPageId();
        } else {
            if (!ctype_digit((string)$requestedPid) || (int)$requestedPid <= 0) {
                throw new \InvalidArgumentException('--pid must be a positive page UID.');
            }
            $pid = (int)$requestedPid;
        }

        $page = BackendUtility::getRecord('pages', $pid);
        if (!is_array($page)) {
            throw new \InvalidArgumentException('Page ' . $pid . ' was not found.');
        }
        // The runner creates a standard QA page and a sysfolder below the selected parent.
        // Both inherit the parent's TSconfig.
        $ts = BackendUtility::getPagesTSconfig($pid);
        $wizard = $ts['mod.']['wizards.']['newContentElement.']['wizardItems.'] ?? [];
        $tce = $ts['TCEFORM.']['tt_content.'] ?? [];
        $list = $ts['mod.']['web_list.'] ?? [];

        $wizardItems = null;
        $warning = null;
        try {
            $wizardItems = $this->coreWizardItems($pid);
        } catch (\Throwable $e) {
            $warning = 'Could not read the TYPO3 wizard directly; used page TSconfig: ' . $e->getMessage();
        }

        $fields = [
            'CType' => $this->fieldConfig($tce['CType.'] ?? []),
            'list_type' => $this->fieldConfig($tce['list_type.'] ?? []),
        ];

        // TCEFORM.addItems can re-add an existing TCA content type to the form.
        foreach ($fields['CType']['addItems'] as $value => $label) {
            $exists = false;
            foreach ($data['contentElements'] as $ce) {
                if ($ce['ctype'] === (string)$value) {
                    $exists = true;
                    break;
                }
            }
            if (!$exists && isset($GLOBALS['TCA']['tt_content']['types'][$value])) {
                $data['contentElements'][] = [
                    'ctype' => (string)$value,
                    'label' => (string)$label,
                    'group' => 'default',
                    'description' => '',
                    'isCustom' => true,
                    'hasFlexForm' => false,
                    'fields' => [],
                ];
            }
        }

        $contentAllowed = $this->tableAllowed('tt_content', 1, $list);

        foreach ($data['contentElements'] as &$ce) {
            $ctype = (string)$ce['ctype'];
            $ce = $this->mark($ce, $ctype, null, (string)($ce['group'] ?? 'default'), $wizard, $wizardItems, $fields, $contentAllowed);
        }
        unset($ce);

        foreach ($data['plugins'] as &$plugin) {
            $ctype = (string)$plugin['ctype'];
            $listType = !empty($plugin['listType']) ? (string)$plugin['listType'] : null;
            $group = 'plugins';
            foreach ($data['contentElements'] as $ce) {
                if ($listType === null && $ce['ctype'] === $ctype) {
                    $group = (string)($ce['group'] ?? 'plugins');
                }
            }
            $plugin = $this->mark($plugin, $ctype, $listType, $group, $wizard, $wizardItems, $fields, $contentAllowed);
        }
        unset($plugin);

        foreach ($data['recordTables'] as &$table) {
            $name = (string)$table['table'];
            $table['allowedOnPage'] = $this->tableAllowed($name, 1, $list);
            $table['allowedOnFolder'] = $this->tableAllowed($name, 254, $list);
        }
        unset($table);

        $data['availability'] = [
            'pid' => $pid,
            'source' => $wizardItems !== null ? 'typo3-wizard' : 'tsconfig',
            'tceform' => $fields,
        ];
        if ($warning !== null) {
            $data['availability']['warning'] = $warning;
        }
        return $data;
    }

    private function coreWizardItems(int $pid): array
    {
        if (class_exists(\TYPO3\CMS\Core\Localization\LanguageServiceFactory::class)) {
            $languageFactory = GeneralUtility::makeInstance(\TYPO3\CMS\Core\Localization\LanguageServiceFactory::class);
            $GLOBALS['LANG'] = $languageFactory->createFromUserPreferences($GLOBALS['BE_USER'] ?? null);
        }
        $controller = GeneralUtility::makeInstance(NewContentElementController::class);
        foreach (['id' => $pid, 'uid_pid' => $pid, 'pageInfo' => ['uid' => $pid, 'doktype' => 1], 'colPos' => 0] as $name => $value) {
            $property = new ReflectionProperty(NewContentElementController::class, $name);
            if (PHP_VERSION_ID < 80100) {
            $property->setAccessible(true);
        }
            $property->setValue($controller, $value);
        }
        $request = (new ServerRequest('https://localhost/typo3/'))->withQueryParams(['id' => $pid, 'colPos' => 0]);
        $method = new \ReflectionMethod(NewContentElementController::class, 'getWizards');
        if (PHP_VERSION_ID < 80100) {
            $method->setAccessible(true);
        }
        $items = $method->getNumberOfRequiredParameters() > 0
            ? $method->invoke($controller, $request)
            : $method->invoke($controller);

        if (!isset($GLOBALS['LANG'])) {
            $GLOBALS['LANG'] = GeneralUtility::makeInstance(\TYPO3\CMS\Core\Localization\LanguageServiceFactory::class)->create('default');
        }
        return $this->dispatch($items, $pid, $request);
    }

    private function dispatch(array $items, int $pid, ServerRequest $request): array
    {
        $dispatcher = GeneralUtility::makeInstance(EventDispatcherInterface::class);
        return $dispatcher->dispatch(
            new ModifyNewContentElementWizardItemsEvent($items, ['uid' => $pid, 'doktype' => 1], 0, 0, $pid, $request)
        )->getWizardItems();
    }

    private function mark(array $entry, string $ctype, ?string $listType, string $group, array $wizard, ?array $wizardItems, array $fields, bool $contentAllowed): array
    {
        $allowed = $contentAllowed && $this->fieldAllowed($ctype, $fields['CType']);
        if ($listType !== null) {
            $allowed = $allowed && $this->fieldAllowed($listType, $fields['list_type']);
        }

        if ($wizardItems !== null) {
            $inWizard = false;
            foreach ($wizardItems as $item) {
                $defaults = is_array($item) ? ($item['defaultValues'] ?? []) : [];
                if (!is_array($defaults) || (string)($defaults['CType'] ?? '') !== $ctype) {
                    continue;
                }
                if ($listType !== null && (string)($defaults['list_type'] ?? '') !== $listType) {
                    continue;
                }
                $inWizard = true;
                break;
            }
        } else {
            $name = $listType ?? $ctype;
            $groups = [$group, 'default', 'common'];
            $removed = in_array($group, $this->csv($wizard['removeItems'] ?? []), true);
            foreach ($groups as $g) {
                $conf = $wizard[$g . '.'] ?? [];
                $remove = array_merge(
                    $this->csv($conf['removeItems'] ?? []),
                    $this->csv($conf['elements.']['removeItems'] ?? [])
                );
                if (($g === $group || $group === 'default') && (in_array($name, $remove, true))) {
                    $removed = true;
                }
                foreach ([$conf['show'] ?? null, $conf['elements.']['show'] ?? null] as $show) {
                    if (is_string($show)) {
                        if ($g === $group || $group === 'default') {
                            if (!in_array($name, $this->csv($show), true)) {
                                $removed = true;
                            }
                        }
                    }
                }
            }
            $inWizard = !$removed;
        }

        $entry['availableInWizard'] = $allowed && $inWizard;
        $entry['allowedOnPage'] = $allowed;
        if (!$allowed) {
            $entry['unavailableReason'] = 'not available on this page (hidden by TSconfig/site set)' .
                ($contentAllowed ? '; removed by TCEFORM' : '; tt_content is not allowed on this page');
        } elseif (!$inWizard) {
            $entry['unavailableReason'] = 'not available on this page (hidden by TSconfig/site set)';
        }
        return $entry;
    }

    private function fieldConfig(array $conf): array
    {
        $added = [];
        foreach (($conf['addItems.'] ?? []) as $key => $label) {
            $key = (string)$key;
            if (!str_ends_with($key, '.') && is_string($label)) {
                $added[$key] = $label;
            }
        }
        return [
            'removeItems' => $this->csv($conf['removeItems'] ?? []),
            'keepItems' => array_key_exists('keepItems', $conf) ? $this->csv($conf['keepItems']) : null,
            'addItems' => $added,
        ];
    }

    private function fieldAllowed(string $value, array $conf): bool
    {
        if (in_array($value, $conf['removeItems'], true)) {
            return false;
        }
        return $conf['keepItems'] === null || in_array($value, $conf['keepItems'], true);
    }

    private function tableAllowed(string $table, int $doktype, array $list): bool
    {
        $ctrl = $GLOBALS['TCA'][$table]['ctrl'] ?? null;
        if (!is_array($ctrl) || !empty($ctrl['readOnly'])) {
            return false;
        }
        if ((int)($ctrl['rootLevel'] ?? 0) === 1) {
            return false;
        }
        if (in_array($table, $this->csv($list['deniedNewTables'] ?? []), true)) {
            return false;
        }
        $allowed = $this->csv($list['allowedNewTables'] ?? []);
        if ($allowed !== [] && !in_array($table, $allowed, true)) {
            return false;
        }
        $registry = GeneralUtility::makeInstance(PageDoktypeRegistry::class);
        return $registry->isRecordTypeAllowedForDoktype($table, $doktype)
            || ($doktype === 1 && (bool)($ctrl['security']['ignorePageTypeRestriction'] ?? false))
            || ($doktype === 1 && (bool)($ctrl['security']['allowTableOnStandardPages'] ?? false));
    }

    private function csv(mixed $value): array
    {
        if (is_array($value)) {
            return array_values(array_map('strval', array_filter($value, 'is_scalar')));
        }
        return GeneralUtility::trimExplode(',', (string)$value, true);
    }
}
}

namespace {



/**
 * TYPO3 QA Agent standalone helper.
 *
 * Bootstraps TYPO3 itself (Composer or classic install) and runs the same
 * operations the optional legacy companion extension provided, with JSON output.
 * Nothing is installed into the TYPO3 project.
 *
 * Usage (run from the TYPO3 project root):
 *   php qa-helper.php <discover|fixture|cleanup|user> [--option=value ...]
 *   echo '<password>' | php qa-helper.php user --username=qa_bot --role=admin --password-stdin
 *
 * Options can also be passed as one JSON object on stdin:
 *   echo '{"command":"discover","pid":1}' | php qa-helper.php
 */

final class QaHelperInput
{
    /** @var array<string, mixed> */
    private array $options;

    public function __construct(array $options)
    {
        $this->options = $options;
    }

    public function getOption(string $name)
    {
        return array_key_exists($name, $this->options) ? $this->options[$name] : null;
    }

    public function has(string $name): bool
    {
        return array_key_exists($name, $this->options);
    }
}

final class QaHelperOutput
{
    public function writeln($messages, int $options = 0): void
    {
        foreach ((array)$messages as $m) {
            echo $m, "\n";
        }
    }

    public function write($messages, bool $newline = false, int $options = 0): void
    {
        foreach ((array)$messages as $m) {
            echo $m, $newline ? "\n" : '';
        }
    }
}

function qaHelperFail(string $message, int $code = 1): void
{
    echo json_encode(['ok' => false, 'error' => $message], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES), "\n";
    exit($code);
}

/** Find the TYPO3 autoloader and project root from the current directory upwards. */
function qaHelperLocate(): array
{
    $dir = getcwd() ?: __DIR__;
    for ($i = 0; $i < 20; $i++) {
        if (is_file($dir . '/vendor/autoload.php') && (is_dir($dir . '/vendor/typo3/cms-core') || is_file($dir . '/composer.json'))) {
            return ['autoload' => $dir . '/vendor/autoload.php', 'root' => $dir, 'type' => 'composer'];
        }
        if (is_dir($dir . '/typo3conf')) {
            foreach (['/typo3_src/vendor/autoload.php', '/typo3/sysext/core/vendor/autoload.php'] as $rel) {
                if (is_file($dir . $rel)) {
                    return ['autoload' => $dir . $rel, 'root' => $dir, 'type' => 'classic'];
                }
            }
        }
        $parent = dirname($dir);
        if ($parent === $dir) {
            break;
        }
        $dir = $parent;
    }
    qaHelperFail('No TYPO3 installation found in ' . getcwd() . ' (looked for vendor/autoload.php or a classic typo3conf/ install).');
    return [];
}

function qaHelperBootstrap(): void
{
    $loc = qaHelperLocate();
    if (!defined('TYPO3_MODE') && PHP_VERSION_ID < 80000) {
        define('TYPO3_MODE', 'BE');
    }
    if ($loc['type'] === 'classic') {
        // Classic mode derives the project paths from the script location.
        $_SERVER['SCRIPT_FILENAME'] = $loc['root'] . '/index.php';
        $_SERVER['SCRIPT_NAME'] = '/index.php';
        $_SERVER['PHP_SELF'] = '/index.php';
    }
    $classLoader = require $loc['autoload'];
    $cliType = defined(\TYPO3\CMS\Core\Core\SystemEnvironmentBuilder::class . '::REQUESTTYPE_CLI')
        ? constant(\TYPO3\CMS\Core\Core\SystemEnvironmentBuilder::class . '::REQUESTTYPE_CLI')
        : 2;
    \TYPO3\CMS\Core\Core\SystemEnvironmentBuilder::run(0, $cliType);
    \TYPO3\CMS\Core\Core\Bootstrap::init($classLoader);
    // The helper must not fail on PHP deprecation notices (e.g. PHP 8.5 with TYPO3 in Development context).
    $qaPreviousErrorHandler = set_error_handler(null);
    set_error_handler(static function (int $errno, string $errstr, string $errfile = '', int $errline = 0) use (&$qaPreviousErrorHandler) {
        if ($errno === E_DEPRECATED || $errno === E_USER_DEPRECATED) {
            return true;
        }
        return is_callable($qaPreviousErrorHandler) ? (bool)$qaPreviousErrorHandler($errno, $errstr, $errfile, $errline) : false;
    });
    $cliUserClass = 'TYPO3\\CMS\\Core\\Authentication\\CommandLineUserAuthentication';
    if (class_exists($cliUserClass)) {
        \TYPO3\CMS\Core\Core\Bootstrap::initializeBackendUser($cliUserClass);
    } else {
        \TYPO3\CMS\Core\Core\Bootstrap::initializeBackendUser();
    }
    if (method_exists(\TYPO3\CMS\Core\Core\Bootstrap::class, 'initializeBackendAuthentication')) {
        try {
            \TYPO3\CMS\Core\Core\Bootstrap::initializeBackendAuthentication();
        } catch (\Throwable $e) {
            // CLI user is already authenticated in most versions.
        }
    }
    if (!isset($GLOBALS['BE_USER']) || !$GLOBALS['BE_USER'] instanceof \TYPO3\CMS\Core\Authentication\BackendUserAuthentication) {
        qaHelperFail('Could not initialize the TYPO3 CLI backend user (_cli_).');
    }
}

function qaHelperModuleRegistry()
{
    foreach (['TYPO3\\CMS\\Backend\\Module\\ModuleRegistry', 'TYPO3\\CMS\\Backend\\Module\\ModuleLoader'] as $cls) {
        if (class_exists($cls) && $cls === 'TYPO3\\CMS\\Backend\\Module\\ModuleRegistry') {
            try {
                return \TYPO3\CMS\Core\Utility\GeneralUtility::makeInstance($cls);
            } catch (\Throwable $e) {
                return null;
            }
        }
    }
    return null;
}

function qaHelperParseArgs(array $argv): array
{
    $command = '';
    $options = [];
    $stdin = stream_isatty(STDIN) ? '' : (string)stream_get_contents(STDIN);
    $json = null;
    $trim = ltrim($stdin);
    if ($trim !== '' && $trim[0] === '{') {
        $json = json_decode($trim, true);
    }
    if (is_array($json)) {
        $command = (string)($json['command'] ?? '');
        foreach ($json as $k => $v) {
            if ($k !== 'command') {
                $options[$k] = $v;
            }
        }
    }
    foreach (array_slice($argv, 1) as $arg) {
        if (strpos($arg, '--') === 0) {
            $arg = substr($arg, 2);
            if (strpos($arg, '=') !== false) {
                [$k, $v] = explode('=', $arg, 2);
                $options[$k] = $v;
            } else {
                $options[$arg] = true;
            }
        } elseif ($command === '') {
            $command = $arg;
        }
    }
    $command = preg_replace('/^qa:/', '', $command);
    if (!is_array($json) && $stdin !== '') {
        $options['__stdin'] = $stdin;
    }
    return [$command, $options];
}

function qaHelperSnapshot(): void
{
    $gu = \TYPO3\CMS\Core\Utility\GeneralUtility::class;
    $pool = $gu::makeInstance(\TYPO3\CMS\Core\Database\ConnectionPool::class);
    $out = ['ok' => true, 'typo3Version' => (new \TYPO3\CMS\Core\Information\Typo3Version())->getVersion()];
    $count = function (string $table, string $where = '') use ($pool): ?int {
        try {
            $qb = $pool->getQueryBuilderForTable($table);
            $qb->getRestrictions()->removeAll();
            if ($qb->getConnection()->createSchemaManager()->tablesExist([$table]) === false) return null;
            $sql = 'SELECT COUNT(*) FROM ' . $qb->getConnection()->quoteIdentifier($table);
            $cols = array_keys($qb->getConnection()->createSchemaManager()->listTableColumns($table));
            if (in_array('deleted', $cols, true)) $sql .= ' WHERE deleted = 0';
            if ($where !== '') $sql .= (str_contains($sql, ' WHERE ') ? ' AND ' : ' WHERE ') . $where;
            return (int)$qb->getConnection()->fetchOne($sql);
        } catch (\Throwable $e) {
            return null;
        }
    };
    $rows = function (string $table, string $sql) use ($pool): array {
        try {
            $conn = $pool->getConnectionForTable($table);
            return $conn->fetchAllAssociative($sql);
        } catch (\Throwable $e) {
            return [];
        }
    };
    $columns = function (string $table) use ($pool): array {
        try {
            return array_keys($pool->getConnectionForTable($table)->createSchemaManager()->listTableColumns($table));
        } catch (\Throwable $e) {
            return [];
        }
    };

    // Extensions
    $extensions = [];
    try {
        $pm = $gu::makeInstance(\TYPO3\CMS\Core\Package\PackageManager::class);
        foreach ($pm->getActivePackages() as $pkg) {
            $version = '';
            try {
                $meta = $pkg->getPackageMetaData();
                $version = (string)$meta->getVersion();
            } catch (\Throwable $e) {
            }
            if ($version === '' && is_file($pkg->getPackagePath() . 'ext_emconf.php')) {
                $EM_CONF = [];
                $_EXTKEY = $pkg->getPackageKey();
                include $pkg->getPackagePath() . 'ext_emconf.php';
                $version = (string)($EM_CONF[$_EXTKEY]['version'] ?? '');
            }
            $extensions[$pkg->getPackageKey()] = $version;
        }
    } catch (\Throwable $e) {
    }
    ksort($extensions);
    $out['extensions'] = $extensions;

    // Sites
    $sites = [];
    try {
        foreach ($gu::makeInstance(\TYPO3\CMS\Core\Site\SiteFinder::class)->getAllSites() as $site) {
            $langs = [];
            foreach ($site->getAllLanguages() as $lang) {
                $langs[] = ['id' => $lang->getLanguageId(), 'title' => $lang->getTitle(), 'locale' => method_exists($lang, 'getLocale') ? (string)$lang->getLocale() : (string)$lang->getTypo3Language()];
            }
            $cfg = $site->getConfiguration();
            $routes = [];
            foreach (($cfg['routeEnhancers'] ?? []) as $name => $enh) {
                $routes[] = $name . ':' . (string)($enh['type'] ?? '');
            }
            sort($routes);
            $sites[$site->getIdentifier()] = ['rootPageId' => $site->getRootPageId(), 'base' => (string)$site->getBase(), 'languages' => $langs, 'routes' => $routes];
        }
    } catch (\Throwable $e) {
    }
    $out['sites'] = $sites;

    // CTypes and plugins
    $ctypes = [];
    $plugins = [];
    foreach (($GLOBALS['TCA']['tt_content']['columns']['CType']['config']['items'] ?? []) as $item) {
        $value = is_array($item) ? (string)($item['value'] ?? $item[1] ?? '') : '';
        $label = is_array($item) ? (string)($item['label'] ?? $item[0] ?? '') : '';
        if ($value === '' || $value === '--div--') continue;
        $ctypes[$value] = $label;
    }
    foreach (($GLOBALS['TCA']['tt_content']['columns']['list_type']['config']['items'] ?? []) as $item) {
        $value = is_array($item) ? (string)($item['value'] ?? $item[1] ?? '') : '';
        $label = is_array($item) ? (string)($item['label'] ?? $item[0] ?? '') : '';
        if ($value === '' || $value === '--div--') continue;
        $plugins[$value] = $label;
    }
    ksort($ctypes);
    ksort($plugins);
    $out['ctypes'] = $ctypes;
    $out['plugins'] = $plugins;

    // Record tables and counts
    $tables = [];
    foreach ($GLOBALS['TCA'] as $table => $tca) {
        if (in_array($table, ['be_users', 'be_groups', 'be_sessions', 'sys_log', 'sys_history', 'sys_refindex', 'sys_lockedrecords'], true)) continue;
        $n = $count($table);
        if ($n !== null) $tables[$table] = $n;
    }
    ksort($tables);
    $out['tables'] = $tables;

    // Pages
    $out['pages'] = [
        'total' => $count('pages'),
        'hidden' => $count('pages', 'hidden = 1'),
        'doktypes' => [],
    ];
    foreach ($rows('pages', 'SELECT doktype, COUNT(*) AS n FROM pages WHERE deleted = 0 GROUP BY doktype') as $r) {
        $out['pages']['doktypes'][(string)$r['doktype']] = (int)$r['n'];
    }

    // Backend groups
    $groups = [];
    $gcols = $columns('be_groups');
    foreach ($rows('be_groups', 'SELECT * FROM be_groups WHERE deleted = 0') as $g) {
        $pick = function (string $c) use ($g, $gcols): string {
            return in_array($c, $gcols, true) ? trim((string)($g[$c] ?? '')) : '';
        };
        $norm = function (string $s): array {
            $a = array_values(array_filter(array_map('trim', explode(',', $s)), fn($x) => $x !== ''));
            sort($a);
            return $a;
        };
        $groups[(string)$g['title']] = [
            'tables_select' => $norm($pick('tables_select')),
            'tables_modify' => $norm($pick('tables_modify')),
            'non_exclude_fields' => $norm($pick('non_exclude_fields')),
            'explicit_allowdeny' => $norm($pick('explicit_allowdeny')),
            'allowed_modules' => $norm($pick('groupMods')),
            'db_mounts' => $norm($pick('db_mountpoints')),
            'file_mounts' => $norm($pick('file_mountpoints')),
            'pagetypes_select' => $norm($pick('pagetypes_select')),
        ];
    }
    ksort($groups);
    $out['groups'] = $groups;

    // TSconfig
    $normTs = function (string $s): array {
        $lines = [];
        foreach (preg_split('/\r?\n/', $s) as $line) {
            $line = trim($line);
            if ($line === '' || str_starts_with($line, '#')) continue;
            $lines[] = preg_replace('/\s+/', ' ', $line);
        }
        sort($lines);
        return $lines;
    };
    $pageTs = [];
    foreach ($rows('pages', 'SELECT uid, TSconfig FROM pages WHERE deleted = 0 AND TSconfig IS NOT NULL AND TSconfig <> \'\'') as $r) {
        $pageTs[(string)$r['uid']] = $normTs((string)$r['TSconfig']);
    }
    $userTs = [];
    if (in_array('TSconfig', $gcols, true)) {
        foreach ($rows('be_groups', 'SELECT title, TSconfig FROM be_groups WHERE deleted = 0 AND TSconfig IS NOT NULL AND TSconfig <> \'\'') as $r) {
            $userTs['group:' . $r['title']] = $normTs((string)$r['TSconfig']);
        }
    }
    if (in_array('TSconfig', $columns('be_users'), true)) {
        foreach ($rows('be_users', 'SELECT username, TSconfig FROM be_users WHERE deleted = 0 AND TSconfig IS NOT NULL AND TSconfig <> \'\'') as $r) {
            $userTs['user:' . $r['username']] = $normTs((string)$r['TSconfig']);
        }
    }
    $out['pageTsconfig'] = $pageTs;
    $out['userTsconfig'] = $userTs;

    // TypoScript templates
    $ts = [];
    if (in_array('config', $columns('sys_template'))) {
        foreach ($rows('sys_template', 'SELECT uid, pid, title, root, config, constants FROM sys_template WHERE deleted = 0') as $r) {
            $ts[(string)$r['pid'] . ':' . (string)$r['title']] = ['root' => (int)$r['root'], 'setup' => $normTs((string)$r['config']), 'constants' => $normTs((string)$r['constants'])];
        }
    }
    $out['typoscript'] = $ts;

    // Grid / container data
    $cc = $columns('tt_content');
    $grid = ['installed' => isset($extensions['gridelements']) || in_array('tx_gridelements_container', $cc, true), 'grids' => 0, 'children' => [], 'pages' => []];
    if (in_array('tx_gridelements_container', $cc, true)) {
        $grid['grids'] = (int)$count('tt_content', "CType = 'gridelements_pi1'");
        foreach ($rows('tt_content', 'SELECT uid, pid, colPos, tx_gridelements_container AS parent, tx_gridelements_columns AS col FROM tt_content WHERE deleted = 0 AND tx_gridelements_container > 0') as $r) {
            $grid['children'][] = ['uid' => (int)$r['uid'], 'pid' => (int)$r['pid'], 'parent' => (int)$r['parent'], 'col' => (int)$r['col']];
        }
        foreach ($rows('tt_content', "SELECT DISTINCT pid FROM tt_content WHERE deleted = 0 AND hidden = 0 AND (CType = 'gridelements_pi1' OR tx_gridelements_container > 0)") as $r) {
            $grid['pages'][] = (int)$r['pid'];
        }
        $grid['parents'] = array_map('intval', array_column($rows('tt_content', "SELECT uid FROM tt_content WHERE deleted = 0 AND CType = 'gridelements_pi1'"), 'uid'));
    }
    $container = ['installed' => isset($extensions['container']) || in_array('tx_container_parent', $cc, true), 'containers' => 0, 'children' => [], 'pages' => [], 'parents' => []];
    if (in_array('tx_container_parent', $cc, true)) {
        $containerCtypes = [];
        foreach (array_keys($ctypes) as $ct) {
            if (isset($GLOBALS['TCA']['tt_content']['containerConfiguration'][$ct]) || str_contains($ct, 'container')) $containerCtypes[] = $ct;
        }
        $in = $containerCtypes ? "'" . implode("','", array_map('addslashes', $containerCtypes)) . "'" : "''";
        $container['ctypes'] = $containerCtypes;
        $container['containers'] = (int)$count('tt_content', 'CType IN (' . $in . ')');
        foreach ($rows('tt_content', 'SELECT uid, pid, colPos, tx_container_parent AS parent FROM tt_content WHERE deleted = 0 AND tx_container_parent > 0') as $r) {
            $container['children'][] = ['uid' => (int)$r['uid'], 'pid' => (int)$r['pid'], 'parent' => (int)$r['parent'], 'col' => (int)$r['colPos']];
        }
        foreach ($rows('tt_content', 'SELECT DISTINCT pid FROM tt_content WHERE deleted = 0 AND hidden = 0 AND (CType IN (' . $in . ') OR tx_container_parent > 0)') as $r) {
            $container['pages'][] = (int)$r['pid'];
        }
        $container['parents'] = array_map('intval', array_column($rows('tt_content', 'SELECT uid FROM tt_content WHERE deleted = 0 AND CType IN (' . $in . ')'), 'uid'));
    }
    $out['grid'] = $grid;
    $out['container'] = $container;
    echo json_encode($out, JSON_UNESCAPED_SLASHES), "\n";
}

function qaHelperRemoveUsers(array $options): void
{
    $context = (string)\TYPO3\CMS\Core\Core\Environment::getContext();
    if (str_starts_with($context, 'Production')) {
        qaHelperFail('Refusing to remove QA users in Production context.');
    }
    $dry = !empty($options['dry-run']);
    $pool = \TYPO3\CMS\Core\Utility\GeneralUtility::makeInstance(\TYPO3\CMS\Core\Database\ConnectionPool::class);
    $removedUsers = [];
    $removedGroups = [];
    $qb = $pool->getQueryBuilderForTable('be_users');
    $qb->getRestrictions()->removeAll();
    $users = $qb->select('uid', 'username', 'description')->from('be_users')->executeQuery()->fetchAllAssociative();
    foreach ($users as $u) {
        if (str_starts_with((string)($u['description'] ?? ''), '[QA-AGENT]')) {
            $removedUsers[] = ['uid' => (int)$u['uid'], 'username' => (string)$u['username']];
            if (!$dry) {
                $pool->getConnectionForTable('be_users')->delete('be_users', ['uid' => (int)$u['uid']]);
            }
        }
    }
    $qb = $pool->getQueryBuilderForTable('be_groups');
    $qb->getRestrictions()->removeAll();
    $groups = $qb->select('uid', 'title', 'description')->from('be_groups')->executeQuery()->fetchAllAssociative();
    foreach ($groups as $g) {
        if (str_starts_with((string)($g['description'] ?? ''), '[QA-AGENT]')) {
            $removedGroups[] = ['uid' => (int)$g['uid'], 'title' => (string)$g['title']];
            if (!$dry) {
                $pool->getConnectionForTable('be_groups')->delete('be_groups', ['uid' => (int)$g['uid']]);
            }
        }
    }
    echo json_encode(['ok' => true, 'dryRun' => $dry, 'users' => $removedUsers, 'groups' => $removedGroups]), "\n";
}

[$qaCommand, $qaOptions] = qaHelperParseArgs($argv);
if (!in_array($qaCommand, ['discover', 'fixture', 'cleanup', 'user', 'ping', 'remove-users', 'snapshot'], true)) {
    qaHelperFail('Unknown helper command "' . $qaCommand . '". Use discover, fixture, cleanup, user or ping.');
}
qaHelperBootstrap();
if ($qaCommand === 'remove-users') {
    qaHelperRemoveUsers($qaOptions);
    exit(0);
}
if ($qaCommand === 'snapshot') {
    qaHelperSnapshot();
    exit(0);
}
if ($qaCommand === 'ping') {
    echo json_encode(['ok' => true, 'typo3Version' => (new \TYPO3\CMS\Core\Information\Typo3Version())->getVersion(), 'context' => (string)\TYPO3\CMS\Core\Core\Environment::getContext()]), "\n";
    exit(0);
}
// Defaults matching the former command definitions.
$defaults = [
    'fixture' => ['ctype' => 'text', 'fields' => '{}', 'table' => 'tt_content'],
];
foreach ($defaults[$qaCommand] ?? [] as $k => $v) {
    if (!array_key_exists($k, $qaOptions)) {
        $qaOptions[$k] = $v;
    }
}
if ($qaCommand === 'user' && !empty($qaOptions['password-stdin'])) {
    $qaOptions['password-stdin'] = true;
}
$input = new QaHelperInput($qaOptions);
$output = new QaHelperOutput();
$modules = qaHelperModuleRegistry();
try {
    switch ($qaCommand) {
        case 'discover':
            $code = (new \Nitsan\QaAgent\Command\DiscoverCommand($modules))->execute($input, $output);
            break;
        case 'fixture':
            $code = (new \Nitsan\QaAgent\Command\FixtureCommand())->execute($input, $output);
            break;
        case 'cleanup':
            $code = (new \Nitsan\QaAgent\Command\CleanupCommand())->execute($input, $output);
            break;
        case 'user':
            $code = (new \Nitsan\QaAgent\Command\UserCommand(new \Nitsan\QaAgent\Command\DiscoverCommand($modules), $modules))->execute($input, $output);
            break;
        default:
            $code = 1;
    }
} catch (\Throwable $e) {
    qaHelperFail(get_class($e) . ': ' . $e->getMessage());
}
exit($code);


}

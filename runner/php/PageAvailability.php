<?php

declare(strict_types=1);

namespace Nitsan\QaAgent;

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

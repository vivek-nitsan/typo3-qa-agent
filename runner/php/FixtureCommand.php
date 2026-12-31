<?php

declare(strict_types=1);

namespace Nitsan\QaAgent\Command;

use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use TYPO3\CMS\Core\Core\Bootstrap;
use TYPO3\CMS\Core\Core\Environment;
use TYPO3\CMS\Core\Database\ConnectionPool;
use TYPO3\CMS\Core\DataHandling\DataHandler;
use TYPO3\CMS\Core\Utility\GeneralUtility;

final class FixtureCommand extends Command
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

    protected function execute(InputInterface $input, OutputInterface $output): int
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
            return Command::FAILURE;
        }

        $runId = trim((string)$input->getOption('run-id'));
        if ($runId === '') {
            $output->writeln((string)json_encode([
                'ok' => false,
                'error' => '--run-id is required for write actions.',
            ]));
            return Command::FAILURE;
        }

        Bootstrap::initializeBackendAuthentication();
        $tag = '[QA-AGENT ' . $runId . ']';
        $siteFinder = GeneralUtility::makeInstance(\TYPO3\CMS\Core\Site\SiteFinder::class);
        if ($input->getOption('pid') === null) {
            $firstSite = reset($siteFinder->getAllSites());
            if (!$firstSite) {
                $output->writeln((string)json_encode(['ok' => false, 'error' => 'No TYPO3 site found. Pass --pid for a page inside a site.']));
                return Command::FAILURE;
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
                return Command::FAILURE;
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
            return Command::SUCCESS;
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
                return Command::FAILURE;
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
            return Command::SUCCESS;
        }

        if ($action === 'create-record') {
            $table = (string)$input->getOption('table');
            if (!isset($GLOBALS['TCA'][$table])) {
                $output->writeln((string)json_encode(['ok' => false, 'error' => 'Unknown TCA table: ' . $table]));
                return Command::FAILURE;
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
                return Command::FAILURE;
            }

            $uid = (int)($dataHandler->substNEWwithIDs[$newKey] ?? 0);
            $output->writeln((string)json_encode([
                'ok' => true,
                'action' => 'create-record',
                'table' => $table,
                'uid' => $uid,
                'pid' => $pid,
            ], JSON_PRETTY_PRINT));
            return Command::SUCCESS;
        }

        $output->writeln((string)json_encode(['ok' => false, 'error' => 'Unknown action: ' . $action]));
        return Command::FAILURE;
    }

    private function verifyRecord(InputInterface $input, OutputInterface $output): int
    {
        $table = (string)$input->getOption('table');
        if (!isset($GLOBALS['TCA'][$table])) {
            $output->writeln((string)json_encode(['ok' => false, 'error' => 'Unknown TCA table: ' . $table]));
            return Command::FAILURE;
        }
        $uid = (int)$input->getOption('uid');
        if ($uid <= 0) {
            $output->writeln((string)json_encode(['ok' => false, 'error' => 'Valid --uid is required']));
            return Command::FAILURE;
        }

        $conn = GeneralUtility::makeInstance(ConnectionPool::class)->getConnectionForTable($table);
        $row = $conn->select(['*'], $table, ['uid' => $uid])->fetchAssociative();
        $output->writeln((string)json_encode([
            'ok' => $row !== false,
            'table' => $table,
            'uid' => $uid,
            'record' => $row !== false ? $row : null,
        ], JSON_PRETTY_PRINT));
        return Command::SUCCESS;
    }
}

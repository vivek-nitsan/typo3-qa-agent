<?php

declare(strict_types=1);

namespace Nitsan\QaAgent\Command;

use Doctrine\DBAL\ParameterType;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use TYPO3\CMS\Core\Core\Bootstrap;
use TYPO3\CMS\Core\Core\Environment;
use TYPO3\CMS\Core\Database\ConnectionPool;
use TYPO3\CMS\Core\DataHandling\DataHandler;
use TYPO3\CMS\Core\Utility\GeneralUtility;

final class CleanupCommand extends Command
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

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        if (Environment::getContext()->isProduction()) {
            $output->writeln((string)json_encode([
                'ok' => false,
                'error' => 'Refusing to clean up records in Production context.',
            ]));
            return Command::FAILURE;
        }

        $runId = trim((string)$input->getOption('run-id'));
        if ($runId === '' || strlen($runId) < 3) {
            $output->writeln((string)json_encode([
                'ok' => false,
                'error' => 'A valid --run-id (at least 3 chars) is required so only tagged QA records are deleted.',
            ]));
            return Command::FAILURE;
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
            return Command::SUCCESS;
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

        return $errors === [] ? Command::SUCCESS : Command::FAILURE;
    }
}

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
            ->setDescription('Delete only TYPO3 records tagged with [QA-AGENT <runId>]')
            ->addOption('run-id', 'r', InputOption::VALUE_REQUIRED, 'QA run ID to clean up')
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
        $tag = '[QA-AGENT ' . $runId . ']';
        $likePattern = '%' . $tag . '%';

        $pool = GeneralUtility::makeInstance(ConnectionPool::class);

        // Find tagged pages
        $pageQb = $pool->getQueryBuilderForTable('pages');
        $pageQb->getRestrictions()->removeAll();
        $pageRows = $pageQb
            ->select('uid', 'title', 'deleted')
            ->from('pages')
            ->where(
                $pageQb->expr()->like('title', $pageQb->createNamedParameter($likePattern, ParameterType::STRING))
            )
            ->executeQuery()
            ->fetchAllAssociative();

        $pageUids = array_map(static fn(array $r): int => (int)$r['uid'], $pageRows);

        // Find tagged content elements or content elements on tagged pages
        $ceQb = $pool->getQueryBuilderForTable('tt_content');
        $ceQb->getRestrictions()->removeAll();
        $orConditions = [
            $ceQb->expr()->like('header', $ceQb->createNamedParameter($likePattern, ParameterType::STRING)),
            $ceQb->expr()->like('bodytext', $ceQb->createNamedParameter($likePattern, ParameterType::STRING)),
        ];
        if ($pageUids !== []) {
            $orConditions[] = $ceQb->expr()->in('pid', array_map('strval', $pageUids));
        }
        $ceRows = $ceQb
            ->select('uid', 'pid', 'CType', 'header', 'deleted')
            ->from('tt_content')
            ->where($ceQb->expr()->or(...$orConditions))
            ->executeQuery()
            ->fetchAllAssociative();

        $ceUids = array_map(static fn(array $r): int => (int)$r['uid'], $ceRows);

        if ($dryRun) {
            $output->writeln((string)json_encode([
                'ok' => true,
                'dryRun' => true,
                'runId' => $runId,
                'tag' => $tag,
                'pagesFound' => $pageUids,
                'contentElementsFound' => $ceUids,
                'deletedPages' => 0,
                'deletedContentElements' => 0,
            ], JSON_PRETTY_PRINT));
            return Command::SUCCESS;
        }

        $errors = [];
        $cmd = [];
        foreach ($ceUids as $uid) {
            $cmd['tt_content'][$uid]['delete'] = 1;
        }
        foreach ($pageUids as $uid) {
            $cmd['pages'][$uid]['delete'] = 1;
        }

        if ($cmd !== []) {
            Bootstrap::initializeBackendAuthentication();
            $dataHandler = GeneralUtility::makeInstance(DataHandler::class);
            $dataHandler->deleteTree = true;
            $dataHandler->start([], $cmd);
            $dataHandler->process_cmdmap();
            $errors = $dataHandler->errorLog;

            if ($hard) {
                $ceConn = $pool->getConnectionForTable('tt_content');
                foreach ($ceUids as $uid) {
                    $ceConn->delete('tt_content', ['uid' => $uid]);
                }
                $pageConn = $pool->getConnectionForTable('pages');
                foreach ($pageUids as $uid) {
                    $pageConn->delete('pages', ['uid' => $uid]);
                }
            }
        }

        $output->writeln((string)json_encode([
            'ok' => $errors === [],
            'dryRun' => false,
            'hard' => $hard,
            'runId' => $runId,
            'tag' => $tag,
            'deletedPages' => count($pageUids),
            'deletedContentElements' => count($ceUids),
            'pageUids' => $pageUids,
            'contentElementUids' => $ceUids,
            'errors' => $errors,
        ], JSON_PRETTY_PRINT));

        return $errors === [] ? Command::SUCCESS : Command::FAILURE;
    }
}

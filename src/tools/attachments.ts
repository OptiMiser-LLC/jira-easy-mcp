/**
 * Jira MCP Server - Attachment Tools
 *
 * Read-only tools for returning Jira image attachments as MCP image content.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { jiraDownloadAttachment, jiraGet } from '../client.js';
import { formatResponse } from '../config.js';
import { startToolCall, endToolCall, failToolCall } from '../logger.js';
import type { JiraAttachment, JiraIssue } from '../types.js';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 20 * 1024 * 1024;

interface JiraIssueImage {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  contentUrl: string;
  data: string;
}

interface SkippedAttachment {
  id: string;
  filename: string;
  reason: string;
}

interface JiraIssueImagesResult {
  issueKey: string;
  images: JiraIssueImage[];
  skipped: SkippedAttachment[];
}

/**
 * Fetch image attachments from an issue through Jira's authenticated content
 * URLs. An attachment ID can be supplied to retrieve one specific image.
 */
export const getIssueImages = async (
  issueKey: string,
  attachmentId?: string,
  maxImages: number = 5
): Promise<JiraIssueImagesResult> => {
  const params = new URLSearchParams({ fields: 'attachment' });
  const issue = await jiraGet<JiraIssue>(`/issue/${issueKey}?${params}`);
  const allAttachments = issue.fields.attachment || [];
  let attachments: JiraAttachment[];

  if (attachmentId) {
    const attachment = allAttachments.find(item => item.id === attachmentId);
    if (!attachment) {
      throw new Error(`Attachment ${attachmentId} was not found on issue ${issueKey}.`);
    }
    attachments = [attachment];
  } else {
    attachments = allAttachments
      .filter(item => item.mimeType.toLowerCase().startsWith('image/'))
      .slice(0, maxImages);
  }

  const images: JiraIssueImage[] = [];
  const skipped: SkippedAttachment[] = [];
  let totalImageBytes = 0;

  for (const attachment of attachments) {
    if (!attachment.mimeType.toLowerCase().startsWith('image/')) {
      skipped.push({
        id: attachment.id,
        filename: attachment.filename,
        reason: `Attachment MIME type is ${attachment.mimeType}, not an image.`,
      });
      continue;
    }
    if (totalImageBytes + attachment.size > MAX_TOTAL_IMAGE_BYTES) {
      skipped.push({
        id: attachment.id,
        filename: attachment.filename,
        reason: 'Returning this image would exceed the 20 MiB total response limit.',
      });
      continue;
    }

    try {
      const downloaded = await jiraDownloadAttachment(
        attachment.content,
        MAX_IMAGE_BYTES
      );

      if (!downloaded.mimeType.toLowerCase().startsWith('image/')) {
        skipped.push({
          id: attachment.id,
          filename: attachment.filename,
          reason: `Downloaded content type is ${downloaded.mimeType}, not an image.`,
        });
        continue;
      }
      if (totalImageBytes + downloaded.size > MAX_TOTAL_IMAGE_BYTES) {
        skipped.push({
          id: attachment.id,
          filename: attachment.filename,
          reason: 'Returning this image would exceed the 20 MiB total response limit.',
        });
        continue;
      }

      images.push({
        id: attachment.id,
        filename: attachment.filename,
        mimeType: downloaded.mimeType,
        size: downloaded.size,
        contentUrl: downloaded.url,
        data: downloaded.data,
      });
      totalImageBytes += downloaded.size;
    } catch (err) {
      skipped.push({
        id: attachment.id,
        filename: attachment.filename,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { issueKey, images, skipped };
};

/**
 * Register attachment tools with the MCP server.
 */
export const registerAttachmentTools = (server: McpServer): void => {
  server.tool(
    'jira_get_issue_images',
    'Get image attachments from a Jira issue as inline MCP image content. Uses Jira\'s authenticated attachment URLs, so the client does not need a separate browser login. Optionally provide an attachment ID to retrieve one specific image.',
    {
      issueKey: z.string().describe('Issue key (e.g., ZH-52)'),
      attachmentId: z.string().optional().describe('Specific attachment ID to retrieve'),
      maxImages: z.number().min(1).max(10).default(5).describe('Maximum images to return when attachmentId is omitted'),
    },
    async (args) => {
      const callLog = startToolCall('jira_get_issue_images', args);
      try {
        const result = await getIssueImages(
          args.issueKey,
          args.attachmentId,
          args.maxImages
        );
        const imageMetadata = result.images.map(image => ({
          id: image.id,
          filename: image.filename,
          mimeType: image.mimeType,
          size: image.size,
          contentUrl: image.contentUrl,
        }));
        const summary = {
          issueKey: result.issueKey,
          imageCount: result.images.length,
          images: imageMetadata,
          skipped: result.skipped,
        };

        endToolCall(callLog, summary);

        const content: Array<
          | { type: 'text'; text: string }
          | { type: 'image'; data: string; mimeType: string }
        > = [
          { type: 'text', text: formatResponse(summary) },
          ...result.images.map(image => ({
            type: 'image' as const,
            data: image.data,
            mimeType: image.mimeType,
          })),
        ];

        return { content };
      } catch (err) {
        failToolCall(callLog, err);
        throw err;
      }
    }
  );
};

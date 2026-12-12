import {
  publicFormStatusResponse,
  publicFormSubmissionResponse,
  type PublicFormEndpointDependencies,
} from "../../../../../src/public-form-endpoint";
import {
  acceptPublicFormSubmission,
  readPublicFormStatus,
} from "../../../../../src/public-form-runtime";

/**
 * A deployed Worker answers this route in `custom-worker.ts`, before OpenNext
 * (#285). This file answers it under `next dev`, with the same code.
 */
const dependencies: PublicFormEndpointDependencies = {
  readStatus: readPublicFormStatus,
  accept: acceptPublicFormSubmission,
};

export async function GET(
  _request: Request,
  context: { params: Promise<{ formId: string }> },
) {
  const { formId } = await context.params;
  return publicFormStatusResponse(formId, dependencies);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ formId: string }> },
) {
  const { formId } = await context.params;
  return publicFormSubmissionResponse(request, formId, dependencies);
}
